/** The part of Claude Code's module API that `plugins/talkative/claude/register.ts` uses: its types are there only inside Claude Code. */
declare module "claude-code" {
  type Step = AsyncGenerator<any, { toolUses: { name: string; input: unknown }[] }>;
  type Handler<E, R> = ($: any, e: E, next: (e: E) => R) => R;
  interface On {
    (event: "turn.step", handler: Handler<any, Step>): void;
    (event: "session.append", only: object, handler: Handler<{ agentId?: string; message: { content: { type: string }[] } }, Promise<unknown>>): void;
    (event: string, handler: Handler<any, Promise<any>>): void;
    (event: string, only: object, handler: Handler<any, Promise<any>>): void;
  }
  export type Register = (on: On) => void;
}
