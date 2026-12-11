import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { MessagesSquare, Send } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import type { ScopedThreadRef } from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { m } from "../../i18n/messages";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

export function ThreadDiscussionPanel(props: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId, threadId } = props.threadRef;
  const stream = useAtomValue(
    serverEnvironment.threadDiscussionLive({ environmentId, input: { threadId } }),
  );
  const messageSnapshot = AsyncResult.value(stream);
  const messages = Option.getOrElse(messageSnapshot, () => []);
  const canSend = useAtomValue(
    serverEnvironment.sendThreadDiscussionMessage.permissionAtom(environmentId),
  );
  const sendMessage = useAtomCommand(serverEnvironment.sendThreadDiscussionMessage, {
    label: "send thread message",
    reportFailure: false,
  });
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || !canSend || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const result = await sendMessage({
      environmentId,
      input: { threadId, body: trimmed },
    }).finally(() => {
      inFlight.current = false;
      setSending(false);
    });
    if (result._tag === "Success") {
      setBody("");
    } else if (!isAtomCommandInterrupted(result)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Message could not be sent.`,
      );
    }
  };

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={gt`Thread messages`}>
      <div className="flex items-center gap-2 border-b border-border/65 px-3 py-2 text-sm font-medium">
        <MessagesSquare className="size-4 text-muted-foreground" aria-hidden />
        <T>Messages</T>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        {Option.isNone(messageSnapshot) ? (
          <p className="my-auto text-center text-sm text-muted-foreground">
            <T>Loading thread messages…</T>
          </p>
        ) : messages.length === 0 ? (
          <p className="my-auto text-center text-sm text-muted-foreground">
            <T>No messages yet. Leave a note for anyone opening this thread.</T>
          </p>
        ) : (
          messages.map((message) => (
            <article
              key={message.id}
              className="rounded-lg border border-border/65 bg-muted/25 p-2.5"
            >
              <header className="mb-1 flex items-baseline justify-between gap-3 text-xs">
                <span className="min-w-0 truncate font-medium">{message.authorLabel}</span>
                <time className="shrink-0 text-muted-foreground" dateTime={message.createdAt}>
                  {new Date(message.createdAt).toLocaleString()}
                </time>
              </header>
              <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
            </article>
          ))
        )}
      </div>
      <form className="space-y-2 border-t border-border/65 p-3" onSubmit={send}>
        <Textarea
          aria-label={gt`Write a message`}
          placeholder={gt`Write a message or leave a note…`}
          value={body}
          maxLength={4000}
          rows={3}
          disabled={!canSend || sending}
          onChange={(event) => setBody(event.target.value)}
        />
        {error ? (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
        {!canSend ? (
          <p className="text-xs text-muted-foreground">
            <T>You can read this thread, but you do not have permission to send messages.</T>
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button
            type="submit"
            size="sm"
            disabled={!canSend || sending || body.trim().length === 0}
          >
            <Send className="size-3.5" aria-hidden />
            <T>Send</T>
          </Button>
        </div>
      </form>
    </section>
  );
}
