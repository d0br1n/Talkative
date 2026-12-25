import { describe, expect, test } from "bun:test";
import { PhoneProtocolError, SETUP_CHANGE, decodeFromPhone, decodeToPhone, encodePhone } from "../../src/shared/phone";
import { badField } from "../../src/shared/validate";
import {
  BAD_SAMPLES, FROM_PHONE_SAMPLES, HALF_EMOJI, SETUP_BAD_SAMPLES, SETUP_FROM_PHONE_SAMPLES, SETUP_TO_PHONE_SAMPLES, TO_PHONE_SAMPLES,
} from "./phone-samples";

/** `m` as it arrives: half an emoji became the replacement character. */
const arrived = <T>(m: T): T => JSON.parse(JSON.stringify(m).replaceAll(JSON.stringify(HALF_EMOJI).slice(1, -1), "\ufffd"));

describe("phone codec", () => {
  test("round-trips every ToPhone variant", () => {
    for (const m of [...TO_PHONE_SAMPLES, ...SETUP_TO_PHONE_SAMPLES]) expect(decodeToPhone(encodePhone(m))).toEqual(arrived(m));
  });
  test("round-trips every FromPhone variant", () => {
    for (const m of [...FROM_PHONE_SAMPLES, ...SETUP_FROM_PHONE_SAMPLES]) expect(decodeFromPhone(encodePhone(m))).toEqual(m);
    for (const m of SETUP_FROM_PHONE_SAMPLES) expect(badField(m, SETUP_CHANGE)).toBeNull();
  });
  test("half an emoji is replaced wherever it is, and a whole one is kept", () => {
    const session = { id: "a", title: `🎉 ${HALF_EMOJI}`, project: "p", harness: "Claude", state: "idle", followed: true } as const;
    const list = encodePhone({ t: "sessions", sessions: [session], focus: "a" });
    expect(JSON.parse(list).sessions[0].title).toBe("🎉 \ufffd");
    expect(JSON.parse(encodePhone({ t: "said", text: `${HALF_EMOJI} 🎉` })).text).toBe("\ufffd 🎉");
    // Swift drops the whole message for one of these escapes
    for (const m of TO_PHONE_SAMPLES) expect(encodePhone(m)).not.toMatch(/\\ud[89a-f]/i);
  });
  test("oversized message throws", () => {
    expect(() => encodePhone({ t: "delta", turnId: "a", block: 0, text: "x".repeat(70000) })).toThrow();
  });
  test("bad input throws PhoneProtocolError", () => {
    expect(() => decodeFromPhone('{"t":"mic"}')).toThrow(PhoneProtocolError);
    expect(() => decodeToPhone('{"t":"nope"}')).toThrow(PhoneProtocolError);
    expect(() => decodeToPhone("{")).toThrow(PhoneProtocolError);
    expect(() => decodeToPhone('{"t":"status","agent":"x","thinking":false,"jobs":0,"audio":true}')).toThrow(PhoneProtocolError);
  });
  test("settings fields are all optional, and model and command names are closed sets", () => {
    expect(decodeFromPhone('{"t":"settings"}')).toEqual({ t: "settings" });
    expect(() => decodeFromPhone('{"t":"settings","model":"gpt"}')).toThrow(PhoneProtocolError);
    expect(() => decodeFromPhone('{"t":"command","name":"approve"}')).toThrow(PhoneProtocolError);
  });
  test("an approval may have no deadline, and focus may be null but not missing", () => {
    const approval = '{"t":"approval","id":"p","tool":"Bash","summary":"s","detail":"{}"}';
    expect(decodeToPhone(approval)).toEqual({ t: "approval", id: "p", tool: "Bash", summary: "s", detail: "{}" });
    expect(decodeToPhone('{"t":"sessions","sessions":[],"focus":null}')).toEqual({ t: "sessions", sessions: [], focus: null });
    expect(() => decodeToPhone('{"t":"sessions","sessions":[]}')).toThrow(PhoneProtocolError);
  });
  test("a session's state is a closed set here (the app is more lenient)", () => {
    const list = (state: string) =>
      `{"t":"sessions","sessions":[{"id":"a","title":"T","project":"P","harness":"Claude","state":"${state}","followed":true}],"focus":"a"}`;
    expect(() => decodeToPhone(list("idle"))).not.toThrow();
    expect(() => decodeToPhone(list("paused"))).toThrow(PhoneProtocolError);
  });
  test("every bad sample throws", () => {
    for (const b of [...BAD_SAMPLES, ...SETUP_BAD_SAMPLES]) {
      const decode = b.dir === "toPhone" ? decodeToPhone : decodeFromPhone;
      expect(() => decode(b.json)).toThrow(PhoneProtocolError);
    }
  });
});
