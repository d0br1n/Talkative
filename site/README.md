# Talkative landing page: owner notes

This is a static page. No build step. No framework. No third-party requests.

## How to view locally

```
python3 -m http.server -d site 8000
```

Then open `http://localhost:8000`.

## How to check

```
uv run --no-project --with pytest python -m pytest tests/test_site.py -q --noconftest
```

`tests/test_site.py` holds the page to the brief's rules on claims, and to its rules on privacy, accessibility, motion, colour and the logo. `--noconftest` leaves out the benchmark's fixtures, which need numpy.

## What's here

- `index.html`: the page. The logo and the small drawings are in it, as SVG.
- `styles.css`: the look, light and dark.
- `mark.js`: the moving bars and their control, the drawing of the app, the diagram toggle, and the placeholder form handler.
- `favicon.svg`, `favicon.png`, `apple-touch-icon.png`: the app icon, drawn with the measures of the app's `render-icon.py`.
- `README.md`: this file.

There are no font files. The page uses the system font, as the app does.

## Placeholders

Each `TODO(owner)` in the source, and what it needs. A test checks the line numbers.

| Where | What it is | What's needed |
|---|---|---|
| `site/index.html:44` | Hero photo slot | Optional. A photo, or leave the bars. |
| `site/index.html:73` | Notify form endpoint | Which service, and its URL. The form sends nothing now. When you wire it up, give the email input a `name` and update the guard test, which currently forbids named fields. |
| `site/index.html:82` | Repository URL, for the hero "Read the design" button | The repository URL, or the design document's. |
| `site/index.html:282` | Repository URL, for the open source "Read the design" button | The repository URL, or the design document's. |
| `site/index.html:324` | Repository URL, footer "Repository" link | The repository URL. |
| `site/mark.js:312` | Notify endpoint in the form script | The same endpoint as above. |

All three links point to `#` until the URL is set: both "Read the design" buttons and the footer "Repository" link. The guard test forbids any `https://` in the page, so it has to allow this one address.

## Open questions

From brief section 10. Please answer before the page goes live.

1. The domain name, and whether "Talkative" is clear to use as a product name (trademark check).
2. The repository is public now. Should the three links go to it?
3. The notify or follow mechanism, if any, and which service.
4. Whether to show a real screenshot of the app. The page shows a drawing for now, and says so.

## Facts that changed after the copy was written

The page still describes the product as it was in November 2026. These lines need the owner's word before they change:

- Talkative can now also talk to every session of a separate session server, with other agents than Claude Code. The page speaks of Claude Code, one coordinator and its subagents only: the page description, the subhead, "It keeps working while you talk", the diagram and "Which coding agent?".
- With such a server an approval waits until it is answered. The page and the drawing say that no answer in time means no.
- There is now a mode in which commands run without asking. The page says that anything that needs your permission waits for you.

## Design decisions

- **The app's look.** The colours, corners, buttons and bars are the app's. Amber means live, on, or waiting for you; everything else is neutral. So the "Follow development" button is grey until there is an email address in the field, then amber.
- **The bars.** Five slanted bars, with the shape and the lean of the app's. They speak once when the page opens. "Listening", "Working" and "Speaking" show what the bars do in the app. The voice is made up: the page never asks for the microphone, and a test keeps it so.
- **Motion.** The bars move for at most 5 seconds at a time (WCAG 2.2.2), then settle. They stop when they leave the screen and wait while the tab is hidden. With Reduce Motion nothing moves: each state is a still picture, and a pressed button dims instead of shrinking. A longer loop would need a visible pause button.
- **The drawing of the app.** The main screen in HTML and CSS, without a status bar. Screen readers hear that it is an illustration. Approve and Deny are real buttons that show the app's states: ready, "Approving", "Approved", and then a line in the conversation. Nothing runs and nothing is sent. Its session name, its command and its closing reply are made up.
- **The logo.** The approved outlines, once in `index.html` and used three times: in the header, in the drawing and, large and quiet, in the footer. Only the one in the header has a name for screen readers. A test holds the outlines to the approved ones.
- **The diagram.** The part that carries your voice is amber, with the bars on it. After the voice side the line is grey and says "Text only".
- **Corners.** Browsers that know `corner-shape` draw Apple's continuous corner. The others show round corners.
- **Without JavaScript** the page reads the same: both diagrams show, the bars stand still, and the buttons that need the script are hidden or switched off.

## Copy to check

- **Headline and subhead.** The headline reads: "Talk to your coding agent like a colleague — from anywhere, on hardware you own." It contains an em dash. Change it if you dislike them. The subhead reads: "Hold a real spoken conversation with Claude Code from your iPhone. Phone in your pocket, screen locked, earbuds in. Interrupt it whenever you like."
- **New lines under the bars.** "In the app, the bars follow your voice.", "In the app, a slow wave means it's on a job." and "In the app, the bars follow the agent's voice." They say "in the app" so that nobody thinks the page is listening.
- **New lines in the drawing of the app.** "Auth refactor", "web-app, Claude Code", "Waiting for you", "Approve this command?", "No answer in time counts as no", "git push origin auth-refactor", "You approved git push", "Pushed. The build is running, and I'll tell you when it's done.", "You denied git push" and "Okay, I won't push. The branch stays on your computer." The rest of its conversation is the transcript's. Under it: "A drawing of the app, not a screenshot. Press Approve or Deny to see what it does." and the button "Ask again".
- **FAQ App Store answer.** Brief section 7 gives an App Store answer. Brief section 8 says not to mention the App Store. The page keeps the section 7 answer, in the FAQ only. It is a plain "No". Please confirm.
- **The form.** It does not send anything yet, and the note under it says it is a placeholder. The email input has no `name`, so even a forced submit carries no address. The button ships `disabled` and `mark.js` enables it, so without JavaScript the button stays off. With JavaScript, pressing it shows: "Not wired up yet. Check back here for news."
- **Privacy section.** It claims no more than is true. Please check every line. The intro: "Talkative is private by default, and the agent host runs on your computer. Here is exactly what that means." The lists:
  - "Stays on your hardware, by default": "Your voice audio, unless you switch on a cloud speech engine." and "Speech recognition and speech output."
  - "What can leave, and when": "Traffic between your phone and your machines travels over your private Tailscale network.", "The text of what you say goes to Claude through Claude Code, with your normal login, as any Claude Code prompt does." and "Your audio, to a cloud speech engine, only if you explicitly switch one on."
- **Host operating system.** The page says "your computer" throughout and names no operating system. The brief rules out Windows and macOS hosts for the first version. Many iPhone owners will read "your computer" as a Mac. Please decide whether to say so. A suggested FAQ item:
  - "Which computers can run it?" Answer: yours to fill in. This is not in the page yet, and the guard tests ban "mac", "macOS" and "Windows" as words, so adjust them if your answer names one.
- **Transcript wording.** The illustrative exchange is: "How's the auth refactor going?" / "Two of three jobs are done. The third is running in the background, so I'm free to talk." / "Which files did the second job touch?" / "Mostly the session code. In short, it—" / "Never mind. Just tell me when the third one finishes." / "The third job just finished and the tests pass. I'd like to push the branch. Tap Approve on your phone." / "(taps Approve)". The dash on the agent's line shows you cutting it off. Please check it sounds like you.
- **"In development." in the hero.** A short line under the subhead, so the present-tense copy does not read as "available now".
- **"iPhone only" in the status line.** The FAQ status line reads "Status: in development. Not released yet. iPhone only." Please confirm you want "iPhone only" stated there as well as in the Android answer.
- **No latency figures.** There are no latency numbers anywhere, so there is no latency TODO.

## Contrast

Ratios use the WCAG 2.x formula. The test computes them again from `styles.css`. Text needs 4.5, and lines and marks need 3.

| Pair | Dark | Light |
|---|---|---|
| text on the page | 17.44 | 16.47 |
| text on a panel | 15.75 | 18.25 |
| text on a button | 13.75 | 14.53 |
| text on the chosen part of a control | 10.98 | 12.37 |
| muted text on the page | 7.58 | 5.57 |
| muted text on a panel | 6.85 | 6.17 |
| amber text on the page | 10.69 | 5.61 |
| text on an amber button | 10.14 | 8.50 |
| text on an amber button, pointed at or pressed | 7.36 | 6.82 |
| Stop, red on its tint | 6.15 | 5.34 |
| edge of the email field on the page | 4.24 | 3.32 |
| edge of the email field on a panel | 3.83 | 3.68 |
| focus ring on the page | 10.69 | 5.61 |
| the bars on the page | 10.69 | 2.71 |

The bars in light mode are below 3. They are the app's colour and a drawing, and there are always words beside them that say the same.
