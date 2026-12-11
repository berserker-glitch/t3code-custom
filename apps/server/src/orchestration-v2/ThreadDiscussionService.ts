import type {
  ThreadDiscussionMessage,
  ThreadDiscussionStreamEvent,
  ThreadId,
} from "@t3tools/contracts";
import { ThreadDiscussionNotFoundError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";

type MessageRow = {
  readonly sequence: number;
  readonly message_id: string;
  readonly thread_id: ThreadId;
  readonly author_label: string;
  readonly body: string;
  readonly created_at: string;
};

const toMessage = (row: MessageRow): ThreadDiscussionMessage => ({
  id: row.message_id,
  threadId: row.thread_id,
  authorLabel: row.author_label,
  body: row.body,
  createdAt: row.created_at,
  sequence: row.sequence,
});

export class ThreadDiscussionService extends Context.Service<
  ThreadDiscussionService,
  {
    readonly stream: (
      threadId: ThreadId,
    ) => Stream.Stream<ThreadDiscussionStreamEvent, ThreadDiscussionNotFoundError>;
    readonly send: (input: {
      readonly threadId: ThreadId;
      readonly body: string;
      readonly authorLabel: string;
    }) => Effect.Effect<ThreadDiscussionMessage, ThreadDiscussionNotFoundError>;
  }
>()("t3/orchestration-v2/ThreadDiscussionService") {}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<ThreadId>();

  const requireThread = Effect.fn("ThreadDiscussionService.requireThread")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<{ readonly thread_id: ThreadId }>`
        SELECT thread_id FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId} AND deleted_at IS NULL
      `.pipe(Effect.orDie);
    if (rows.length === 0) {
      return yield* new ThreadDiscussionNotFoundError({
        threadId,
        message: "This thread is no longer available.",
      });
    }
  });

  const listAfter = (threadId: ThreadId, sequence: number) =>
    sql<MessageRow>`
      SELECT sequence, message_id, thread_id, author_label, body, created_at
      FROM thread_discussion_messages
      WHERE thread_id = ${threadId} AND sequence > ${sequence}
      ORDER BY sequence ASC
    `.pipe(
      Effect.orDie,
      Effect.map((rows) => rows.map(toMessage)),
    );

  const stream: ThreadDiscussionService["Service"]["stream"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* requireThread(threadId);
        // Subscribe before reading the snapshot so a send racing the first read is still observed.
        const subscription = yield* PubSub.subscribe(changes);
        const cursor = yield* Ref.make(0);
        const snapshot = Effect.gen(function* () {
          const messages = yield* listAfter(threadId, 0);
          yield* Ref.set(cursor, messages.at(-1)?.sequence ?? 0);
          return { _tag: "snapshot" as const, threadId, messages };
        });
        const updates = Stream.fromSubscription(subscription).pipe(
          Stream.filter((changedThreadId) => changedThreadId === threadId),
          Stream.mapEffect(() =>
            Ref.get(cursor).pipe(
              Effect.flatMap((lastSequence) => listAfter(threadId, lastSequence)),
              Effect.tap((messages) => {
                const lastSequence = messages.at(-1)?.sequence;
                return lastSequence === undefined ? Effect.void : Ref.set(cursor, lastSequence);
              }),
              Effect.map((messages) =>
                messages.map((message) => ({ _tag: "message" as const, message })),
              ),
            ),
          ),
          Stream.flatMap(Stream.fromIterable),
        );
        return Stream.concat(Stream.fromEffect(snapshot), updates);
      }),
    );

  const send: ThreadDiscussionService["Service"]["send"] = Effect.fn(
    "ThreadDiscussionService.send",
  )(function* (input) {
    yield* requireThread(input.threadId);
    const now = DateTime.formatIso(yield* DateTime.now);
    const id = yield* randomUuidV4;
    const [row] = yield* sql<MessageRow>`
      INSERT INTO thread_discussion_messages (
        message_id, thread_id, author_label, body, created_at
      ) VALUES (
        ${id}, ${input.threadId}, ${input.authorLabel}, ${input.body}, ${now}
      )
      RETURNING sequence, message_id, thread_id, author_label, body, created_at
    `.pipe(Effect.orDie);
    if (!row) throw new Error("Thread discussion message insert returned no row");
    const message = toMessage(row);
    yield* PubSub.publish(changes, input.threadId);
    return message;
  });

  return ThreadDiscussionService.of({ stream, send });
});

export const layer = Layer.effect(ThreadDiscussionService, make);
