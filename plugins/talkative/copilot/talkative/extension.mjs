// Copilot runs this file in a process of its own, beside the session. It has to be JavaScript under this name.
import { joinSession } from "@microsoft/copilot-sdk/extension";
import talkative from "../session.ts";

const leave = await talkative(joinSession);
const end = (gone) => leave(gone).finally(() => process.exit(0));
process.once("SIGTERM", () => end(false));
// Copilot was killed
process.stdin.once("end", () => end(true));
