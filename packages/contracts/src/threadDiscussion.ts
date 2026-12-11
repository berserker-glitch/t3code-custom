import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const THREAD_DISCUSSION_BODY_MAX_LENGTH = 4000;

export const ThreadDiscussionMessage = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  authorLabel: TrimmedNonEmptyString,
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(THREAD_DISCUSSION_BODY_MAX_LENGTH)),
  createdAt: IsoDateTime,
  sequence: NonNegativeInt,
});
export type ThreadDiscussionMessage = typeof ThreadDiscussionMessage.Type;

export const ThreadDiscussionSubscribeInput = Schema.Struct({ threadId: ThreadId });
export type ThreadDiscussionSubscribeInput = typeof ThreadDiscussionSubscribeInput.Type;

export const ThreadDiscussionSendInput = Schema.Struct({
  threadId: ThreadId,
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(THREAD_DISCUSSION_BODY_MAX_LENGTH)),
});
export type ThreadDiscussionSendInput = typeof ThreadDiscussionSendInput.Type;

export const ThreadDiscussionStreamEvent = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    threadId: ThreadId,
    messages: Schema.Array(ThreadDiscussionMessage),
  }),
  Schema.TaggedStruct("message", { message: ThreadDiscussionMessage }),
]);
export type ThreadDiscussionStreamEvent = typeof ThreadDiscussionStreamEvent.Type;

export class ThreadDiscussionNotFoundError extends Schema.TaggedError<ThreadDiscussionNotFoundError>()(
  "ThreadDiscussionNotFoundError",
  { threadId: ThreadId, message: Schema.String },
) {}
