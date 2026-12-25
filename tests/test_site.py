"""Rule guards for the static landing page in site/.

The brief's "claims you may not make" are enforced here as tests so a copy
edit cannot quietly break them. Every site/*.html, site/*.css, site/*.js and
site/*.svg file is scanned, not a fixed list. Only the standard library is
used, so this file also runs on its own:

    uv run --no-project --with pytest python -m pytest tests/test_site.py -q --noconftest
"""

import hashlib
import re
from html.parser import HTMLParser
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent / "site"
FOOTER_LINE = (
    "Talkative is an independent open-source project "
    "and is not affiliated with Anthropic."
)
FAQ_ANTHROPIC_SENTENCE = (
    "It uses your normal Claude Code login, "
    "and Talkative is not affiliated with Anthropic."
)
VOID = {"meta", "link", "br", "hr", "img", "input", "source", "area", "base", "col", "wbr"}
# The app's bars (VoiceBars.swift): how tall each one is in the full mark.
BAR_SHAPE = [0.42, 0.78, 1, 0.62, 0.34]
# The outlines of the approved logo, from the app's Wordmark.svg.
WORDMARK_SHA256 = "29d2c76f2041671c60a5573b98c2719f81f9aeab05299ff5fec879094345e991"


def read_site_files():
    """Every site/*.html, site/*.css, site/*.js and site/*.svg, keyed by file name."""
    files = {}
    for pattern in ("*.html", "*.css", "*.js", "*.svg"):
        for path in sorted(SITE.glob(pattern)):
            files[path.name] = path.read_text(encoding="utf-8")
    assert "index.html" in files, "site/index.html missing"
    return files


def files_of(kind):
    return {n: t for n, t in read_site_files().items() if n.endswith("." + kind)}


class Node:
    def __init__(self, tag, attrs, parent):
        self.tag, self.attrs, self.parent = tag, dict(attrs), parent
        self.children = []  # Node or str

    def classes(self):
        return (self.attrs.get("class") or "").split()

    def text(self):
        return "".join(c if isinstance(c, str) else c.text() for c in self.children)

    def walk(self):
        yield self
        for c in self.children:
            if isinstance(c, Node):
                yield from c.walk()


class Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("#root", [], None)
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs, self.cur)
        self.cur.children.append(node)
        if tag not in VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        self.cur.children.append(Node(tag, attrs, self.cur))

    def handle_endtag(self, tag):
        n = self.cur
        while n is not self.root and n.tag != tag:
            n = n.parent
        if n is not self.root:
            self.cur = n.parent

    def handle_data(self, data):
        self.cur.children.append(data)


def parse(html):
    t = Tree()
    t.feed(html)
    return t.root


def visible_text(node, skip=()):
    """Text a reader sees or hears: no scripts, styles or comments; labels included."""
    out = []
    skip = skip if isinstance(skip, (list, tuple, set)) else (skip,)

    def go(n):
        if any(n is s for s in skip):
            return
        if n.tag in ("script", "style"):
            return
        if n.tag == "meta" and n.attrs.get("name") in ("description", "twitter:description"):
            out.append(n.attrs.get("content", ""))
        if n.tag == "meta" and (n.attrs.get("property") or "").endswith(":description"):
            out.append(n.attrs.get("content", ""))
        for key in ("aria-label", "alt", "title", "placeholder", "value"):
            if n.attrs.get(key):
                out.append(n.attrs[key])
        for c in n.children:
            if isinstance(c, str):
                out.append(c)
            else:
                go(c)

    go(node)
    return re.sub(r"\s+", " ", " ".join(out))


def index_tree():
    return parse(read_site_files()["index.html"])


def find_all(root, tag=None, cls=None):
    return [
        n for n in root.walk()
        if n.tag != "#root" and (tag is None or n.tag == tag)
        and (cls is None or cls in n.classes())
    ]


def by_id(root, ident):
    found = [n for n in root.walk() if n.attrs.get("id") == ident]
    assert len(found) == 1, f"expected one #{ident}, found {len(found)}"
    return found[0]


def css_code():
    return re.sub(r"/\*.*?\*/", "", read_site_files()["styles.css"], flags=re.S)


def faq_item(root, question):
    for d in find_all(root, "details"):
        summ = [c for c in d.children if isinstance(c, Node) and c.tag == "summary"]
        if summ and summ[0].text().strip() == question:
            return d
    return None


# ---------- Copy sources: HTML text, CSS content strings, JS strings ----------

QUOTED = r""""(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'"""
JS_STRING = re.compile(QUOTED + r"|`(?:[^`\\]|\\.)*`", re.S)
CSS_CONTENT = re.compile(r"\bcontent\s*:\s*([^;}]*)", re.I)


def css_strings(css):
    css = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
    out = []
    for decl in CSS_CONTENT.findall(css):
        out += [s[1:-1] for s in re.findall(QUOTED, decl)]
    return out


def js_strings(js):
    return [m.group(0)[1:-1] for m in JS_STRING.finditer(js)]


def copy_sources(html_skip=lambda root: []):
    """(source, text) pairs for every piece of copy a reader can meet."""
    out = []
    for name, text in read_site_files().items():
        if name.endswith((".html", ".svg")):
            root = parse(text)
            out.append((name, visible_text(root, skip=list(html_skip(root)))))
        elif name.endswith(".css"):
            out += [(name + " content", s) for s in css_strings(text)]
        elif name.endswith(".js"):
            out += [(name + " string", s) for s in js_strings(text)]
    return out


# ---------- No external requests ----------

EXTERNAL_ANYWHERE = [
    r"https?://",
    r"""(?:src|href|action|srcset|poster)\s*=\s*["']?\s*(?:https?:)?//""",
    r"""url\(\s*["']?(?:https?:)?//""",
    r"@import",
]
JS_BANNED = [
    r"\bimport\s*\(", r"\bsendBeacon\b", r"\bWebSocket\b", r"\bfetch\s*\(",
    r"\bXMLHttpRequest\b", r"\blocalStorage\b", r"\bsessionStorage\b",
    r"\bindexedDB\b", r"\bEventSource\b", r"document\.cookie",
]
# The bars only act a voice: the page never asks for the microphone.
JS_MICROPHONE = [
    r"getUserMedia", r"mediaDevices", r"AudioContext", r"SpeechRecognition",
    r"MediaRecorder", r"\bnavigator\b",
]
SVG_NAMESPACE = ' xmlns="http://www.w3.org/2000/svg"'


def test_no_external_requests():
    files = read_site_files()
    for name, text in files.items():
        if name.endswith(".svg"):
            # A file of its own needs its namespace, which is a name and not a request.
            text = text.replace(SVG_NAMESPACE, "", 1)
        for pat in EXTERNAL_ANYWHERE:
            assert not re.search(pat, text, re.I), f"{name}: matches {pat}"
        if name.endswith(".js"):
            for pat in JS_BANNED + JS_MICROPHONE:
                assert not re.search(pat, text), f"{name}: uses {pat}"
    for name, text in files.items():
        if name.endswith(".html"):
            assert not find_all(parse(text), "iframe"), name
            assert not find_all(parse(text), "object"), name
            assert not find_all(parse(text), "embed"), name


def test_mark_js_is_the_only_script_and_local():
    scripts = []
    for name, text in files_of("html").items():
        root = parse(text)
        for node in root.walk():
            if node.tag == "script":
                scripts.append((name, node))
            for attr in node.attrs:
                assert not attr.lower().startswith("on"), f"{name}: inline handler {attr}"
    assert len(scripts) == 1, scripts
    name, node = scripts[0]
    assert name == "index.html"
    assert node.attrs.get("src") == "mark.js"
    assert not node.text().strip(), "inline script body"
    assert (SITE / "mark.js").is_file()
    assert set(files_of("js")) == {"mark.js"}


# ---------- Banned claims (brief section 8) ----------

BANNED = [
    "available now", "download", "coming soon", "completely private",
    "end-to-end", "end to end", "e2e", "encrypted", "revolutionary",
    "ai-powered", "powered by", "sub-second", "latency", "instant",
    "seamless", "magic", "testimonial", "users", "stars", "official",
    "partner", "endorsed", "sidetone", "livekit", "whisper", "sherpa",
    "kokoro", "windows",
]
BANNED_RE = [
    (r"\b\d+(\.\d+)?\s?(s|ms|milliseconds?|secs?|seconds?)\b", re.I),
    (r"\d+\s?%", 0),
    (r"under a second", re.I),
    (r"half a second", re.I),
    (r"real[\s-]?time", re.I),
    (r"\bmac(os)?\b", re.I),
    (r"\bHappy\b", 0),  # the project, by name; "happy" the word is fine
]


def test_banned_claims_absent():
    for source, text in copy_sources():
        low = text.lower()
        for term in BANNED:
            assert term not in low, f"banned term {term!r} in {source}"
        for pat, flags in BANNED_RE:
            assert not re.search(pat, text, flags), f"banned pattern {pat!r} in {source}"


def test_android_only_in_its_faq_item():
    root = index_tree()
    item = faq_item(root, "Does it work on Android?")
    assert item is not None, "FAQ item 'Does it work on Android?' missing"
    for source, text in copy_sources(lambda r: [faq_item(r, "Does it work on Android?")]):
        assert "android" not in text.lower(), f"Android mentioned in {source}"


def test_app_store_only_in_faq():
    root = index_tree()
    item = faq_item(root, "Is it in the App Store?")
    assert item is not None, "FAQ item 'Is it in the App Store?' missing"
    assert "app store" in visible_text(item).lower()
    for source, text in copy_sources(lambda r: [faq_item(r, "Is it in the App Store?")]):
        assert "app store" not in text.lower(), f"App Store mentioned in {source}"


def test_anthropic_mentions_limited():
    seen = set()
    for source, text in copy_sources():
        for s in re.split(r"(?<=[.!?])\s+", text):
            if "anthropic" in s.lower():
                s = s.strip()
                assert s in (FOOTER_LINE, FAQ_ANTHROPIC_SENTENCE), f"{source}: {s}"
                seen.add(s)
    assert seen == {FOOTER_LINE, FAQ_ANTHROPIC_SENTENCE}


def test_footer_line_verbatim():
    footers = find_all(index_tree(), "footer")
    assert footers and FOOTER_LINE in visible_text(footers[0])


# ---------- Page structure ----------

def test_owner_todos_present():
    html = read_site_files()["index.html"]
    for s in ("TODO(owner): repository URL", "TODO(owner): notify endpoint",
              "TODO(owner): hero photo"):
        assert s in html


def test_notify_form_cannot_leak_without_js():
    root = index_tree()
    forms = [n for n in root.walk() if "data-notify-form" in n.attrs]
    assert len(forms) == 1
    form = forms[0]
    for n in form.walk():
        if n.tag in ("input", "select", "textarea", "button", "object", "output"):
            assert "name" not in n.attrs, f"named field <{n.tag} name=...> in notify form"
    assert not [n for n in root.walk() if "form" in n.attrs and n.tag != "form"], \
        "a field joins the form from outside via form="
    buttons = find_all(form, "button")
    assert buttons and all("disabled" in b.attrs for b in buttons), "button must ship disabled"
    assert "placeholder" in visible_text(form).lower()
    js = read_site_files()["mark.js"]
    assert re.search(r"\.disabled\s*=\s*false", js), "mark.js must enable the button"


def test_hero_says_in_development_before_the_form():
    root = index_tree()
    hero = find_all(root, "section", "hero")[0]
    text = visible_text(hero)
    assert "In development." in text
    assert text.index("In development.") < text.index("Email, to follow development")


def test_transcript_is_short_and_marked():
    root = index_tree()
    transcripts = find_all(root, cls="transcript")
    assert len(transcripts) == 1 and transcripts[0].tag == "ol"
    items = [c for c in transcripts[0].children if isinstance(c, Node) and c.tag == "li"]
    assert 1 <= len(items) <= 8
    section = transcripts[0].parent
    while section.tag != "section" and section.parent is not None:
        section = section.parent
    assert "Illustrative" in visible_text(section)
    # Bubbles show who speaks only to the eye.
    for li in items:
        speaker = "You: " if "you" in li.classes() else "Talkative: "
        first = li.children[0]
        assert isinstance(first, Node) and "sr-only" in first.classes(), li.text()
        assert first.text() == speaker, li.text()


def test_six_points():
    points = find_all(index_tree(), cls="point")
    assert len(points) == 6
    assert all(len(find_all(p, "h3")) == 1 and find_all(p, "p") for p in points)


def test_diagrams_have_a_label_and_a_list():
    root = index_tree()
    for ident in ("diagram-split", "diagram-local"):
        box = by_id(root, ident)
        drawing = [n for n in find_all(box, "div") if n.attrs.get("role") == "img"]
        assert len(drawing) == 1 and drawing[0].attrs.get("aria-label")
        inner = [c for c in drawing[0].children if isinstance(c, Node)]
        assert all(c.attrs.get("aria-hidden") == "true" for c in inner)
        assert find_all(box, "h3") and len(find_all(find_all(box, "ol")[0], "li")) >= 3
        assert "hidden" not in box.attrs, "without the script both diagrams show"
    # The claim the split diagram makes: only text goes on from the voice server.
    assert "Text only" in by_id(root, "diagram-split").text()


def test_controls_that_need_the_script_ship_hidden_or_disabled():
    root = index_tree()
    toggles = {b.attrs["data-diagram"]: b for b in find_all(root, "button") if "data-diagram" in b.attrs}
    assert set(toggles) == {"split", "local"}
    assert toggles["split"].attrs["aria-pressed"] == "true"
    assert toggles["local"].attrs["aria-pressed"] == "false"
    assert all("hidden" in b.attrs for b in toggles.values())
    voice = [n for n in root.walk() if "data-voice" in n.attrs]
    assert len(voice) == 1 and "hidden" in voice[0].attrs
    modes = [b.attrs["data-mode"] for b in find_all(voice[0], "button")]
    assert modes == ["listening", "working", "speaking"]
    answers = [b for b in find_all(root, "button") if "data-answer" in b.attrs]
    assert [b.attrs["data-answer"] for b in answers] == ["deny", "approve"]
    assert all("disabled" in b.attrs for b in answers)
    # Nothing else is a button, so nothing on the page is a dead one.
    submit = [b for b in find_all(root, "button") if b.attrs.get("type") == "submit"]
    again = [b for b in find_all(root, "button") if "data-demo-again" in b.attrs]
    assert len(submit) == 1 and len(again) == 1 and "hidden" in again[0].attrs
    assert len(find_all(root, "button")) == len(toggles) + len(modes) + len(answers) + 2


FOCUSABLE = {"a", "button", "input", "select", "textarea", "summary"}


def test_the_drawing_of_the_app_is_marked_as_one():
    root = index_tree()
    figures = find_all(root, "figure")
    assert len(figures) == 1
    figure = figures[0]
    assert "illustration" in figure.attrs.get("aria-label", "").lower()
    assert "not a screenshot" in find_all(figure, "figcaption")[0].text()
    main = find_all(figure, cls="phone-main")[0]
    assert main.attrs.get("role") == "img"
    assert "Illustration" in main.attrs["aria-label"] and "not a screenshot" in main.attrs["aria-label"]
    # The page says that no answer means no, and so must the drawing.
    assert "No answer in time counts as no" in figure.text()


def test_nothing_focusable_hides_from_screen_readers():
    for n in index_tree().walk():
        if n.attrs.get("aria-hidden") == "true" or n.attrs.get("role") == "img":
            for inner in n.walk():
                assert inner.tag not in FOCUSABLE and "tabindex" not in inner.attrs, \
                    f"<{inner.tag}> inside a drawing"


# ---------- The look: the logo, the bars, no trace of the old one ----------

def test_logo_has_one_accessible_name():
    root = index_tree()
    named = [n for n in root.walk() if n.attrs.get("aria-label") == "Talkative"]
    assert len(named) == 1
    logo = named[0]
    assert logo.tag == "svg" and logo.attrs.get("role") == "img"
    header = logo.parent
    while header.tag != "header" and header.parent is not None:
        header = header.parent
    assert header.tag == "header", "the logo with the name belongs in the header"
    uses = [n for n in find_all(root, "use") if n.attrs.get("href") == "#wordmark"]
    assert len(uses) == 3, "header, drawing of the app, footer"
    for use in uses:
        if use.parent is not logo:
            n = use
            while n is not None and n.attrs.get("aria-hidden") != "true":
                n = n.parent
            assert n is not None, "a second logo must be hidden from screen readers"


def test_logo_keeps_its_approved_outlines():
    symbol = by_id(index_tree(), "wordmark")
    paths = find_all(symbol, "path")
    assert symbol.attrs.get("viewbox") == "0 0 444.5 73.8"
    assert len(paths) == 1 and set(paths[0].attrs) == {"d"}
    assert hashlib.sha256(paths[0].attrs["d"].encode()).hexdigest() == WORDMARK_SHA256


def test_the_mark_is_the_apps_five_bars():
    root = index_tree()

    def tall(rect):
        scale = re.fullmatch(r"scale\(1 ([\d.]+)\)", rect.attrs.get("transform", "scale(1 1)"))
        return float(rect.attrs["height"]) * float(scale.group(1))

    for ident, share in (("hero-mark", 1), ("mark", 1), ("demo-mark", 0.4)):
        rects = find_all(by_id(root, ident), "rect")
        top = max(map(tall, rects)) / share
        assert [round(tall(r) / top, 3) for r in rects] == [round(h * share, 3) for h in BAR_SHAPE], ident
        assert find_all(by_id(root, ident), "g")[0].attrs["transform"] == "skewX(-10)", ident
    icon = find_all(parse(read_site_files()["favicon.svg"]), "rect")[1:]  # after the ground
    assert [round(tall(r) / 640, 2) for r in icon] == BAR_SHAPE
    assert f"SHAPE = {BAR_SHAPE}" in read_site_files()["mark.js"]


def test_no_trace_of_the_crt_look():
    files = read_site_files()
    css = css_code()
    for term in ("text-shadow", "repeating-linear-gradient", "radial-gradient",
                 "scanline", "vignette", "phosphor", "flicker", "glow"):
        assert term not in css.lower(), f"{term} in styles.css"
    root = index_tree()
    assert not find_all(root, "pre"), "ASCII art lived in <pre>"
    for name, text in files.items():
        assert not re.search("[\u2500-\u259f\u25b2-\u25ff\u203a]", text), \
            f"{name}: box-drawing, block or prompt characters"
    for h in find_all(root, "h2") + find_all(root, "h3"):
        assert re.match(r"[A-Z]", h.text().strip()), h.text()
    for s in css_strings(files["styles.css"]):
        assert s == "", f"CSS writes {s!r} into the page"
    for b in find_all(root, "button") + find_all(root, "a"):
        assert "[" not in b.text(), b.text()


def test_motion_is_bounded():
    """WCAG 2.2.2: nothing moves for more than 5 seconds unless asked again."""
    css = css_code()
    assert "infinite" not in css
    for decl in re.findall(r"\banimation\s*:\s*([^;}]+)", css):
        times = [float(n) for n in re.findall(r"(?<![\w.])(\d*\.?\d+)s\b", decl)]
        counts = [int(n) for n in re.findall(r"(?<![\w.(,])(\d+)(?![\w.])", re.sub(r"\([^)]*\)", "", decl))]
        assert sum(times) * max(counts or [1]) <= 5, decl
    js = read_site_files()["mark.js"]
    assert "MAX_MS = 5000" in js and "used + 34 > MAX_MS" in js
    assert "IntersectionObserver" in js and "visibilitychange" in js
    assert "setInterval" not in js, "only the bounded run may repeat"


def test_reduce_motion_stops_everything():
    js = read_site_files()["mark.js"]
    assert "prefers-reduced-motion: reduce" in js
    assert re.search(r"if \(reduced\(\) \|\| !onScreen\) \{ finish\(\); return; \}", js)
    m = re.search(r"@media \(prefers-reduced-motion: reduce\) \{(.*?)\n\}", css_code(), re.S)
    assert m and "animation: none !important" in m.group(1) and "transition: none !important" in m.group(1)


# ---------- Contrast, from the colours in styles.css ----------

TEXT_PAIRS = [  # (text, ground), 4.5:1
    ("text", "bg"), ("text", "surface"), ("text", "control"), ("text", "raised"),
    ("muted", "bg"), ("muted", "surface"),
    ("accent-text", "bg"), ("on-accent", "accent"), ("on-accent", "accent-press"),
    ("danger", "danger-tint"),
]
DRAWN_PAIRS = [  # (mark, ground), 3:1
    ("edge", "bg"), ("edge", "surface"), ("accent-text", "surface"),
    ("good", "bg"), ("danger", "bg"),
]
# In light mode the bars are 2.7:1, as in the app: a drawing, always with words beside it.
BARS_AT_LEAST = 2.7


def palettes():
    css = css_code()
    blocks = re.findall(r":root\s*\{([^}]*)\}", css)
    assert len(blocks) == 2, "light, then dark"
    light, dark = (dict(re.findall(r"--([\w-]+):\s*(#[0-9A-Fa-f]{6})\b", b)) for b in blocks)
    assert set(light) == set(dark), "each colour needs both modes"
    return {"light": light, "dark": dark}


def contrast(a, b):
    def luminance(colour):
        channels = [int(colour[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        r, g, b = (c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in channels)
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    low, high = sorted((luminance(a), luminance(b)))
    return (high + 0.05) / (low + 0.05)


def test_contrast_in_both_modes():
    assert round(contrast("#000000", "#FFFFFF"), 1) == 21
    for mode, colours in palettes().items():
        for pairs, least in ((TEXT_PAIRS, 4.5), (DRAWN_PAIRS, 3), ([("bars", "bg")], BARS_AT_LEAST)):
            for front, ground in pairs:
                ratio = contrast(colours[front], colours[ground])
                assert ratio >= least, f"{mode}: {front} on {ground} is {ratio:.2f}, needs {least}"


def test_colours_only_come_from_the_tokens():
    css = css_code()
    rules = re.sub(r":root\s*\{[^}]*\}", "", css)
    assert not re.search(r"#[0-9a-fA-F]{3,8}\b(?=[^{}]*[;}])", rules.replace("#000 18px", "")), \
        "a colour outside :root is not covered by the contrast test"


# ---------- Files ----------

def test_every_file_is_used_and_every_link_exists():
    files = read_site_files()
    linked = {"index.html", "README.md"}
    for n in index_tree().walk():
        for key in ("href", "src"):
            target = n.attrs.get(key, "#")
            if not target.startswith("#"):
                linked.add(target)
    linked |= {m.strip("\"'") for m in re.findall(r"url\(([^)]*)\)", files["styles.css"])}
    there = {str(p.relative_to(SITE)) for p in SITE.rglob("*") if p.is_file()}
    assert linked == there


def test_readme_points_at_the_owners_todos():
    readme = (SITE / "README.md").read_text(encoding="utf-8")
    listed = {(name, int(line)) for name, line in re.findall(r"`site/([\w.]+):(\d+)`", readme)}
    there = {
        (name, i) for name, text in read_site_files().items()
        for i, line in enumerate(text.splitlines(), 1) if "TODO(owner)" in line
    }
    assert listed == there


# ---------- Page basics ----------

def test_hooks_for_later_tasks():
    html = read_site_files()["index.html"]
    root = parse(html)
    assert [n.tag for n in root.walk() if n.attrs.get("id") == "main"] == ["main"]
    assert [n.tag for n in root.walk() if n.attrs.get("id") == "hero-mark"] == ["svg"]
    forms = [n for n in root.walk() if "data-notify-form" in n.attrs]
    assert len(forms) == 1
    assert find_all(forms[0], "input") and find_all(forms[0], "label")
    assert any(p.attrs.get("role") == "status" for p in find_all(forms[0], "p"))
    assert 'href="styles.css"' in html
    assert re.search(r'<script src="mark\.js" defer></script>', html)


def test_document_basics():
    html = read_site_files()["index.html"]
    root = parse(html)
    htmls = find_all(root, "html")
    assert htmls and htmls[0].attrs.get("lang") == "en"
    assert len(find_all(root, "h1")) == 1
    assert any(a.attrs.get("href") == "#main" for a in find_all(root, "a"))
    metas = [m.attrs for m in find_all(root, "meta")]
    assert any(m.get("name") == "viewport" for m in metas)
    assert any(m.get("name") == "color-scheme" and m.get("content") == "light dark" for m in metas)


# ---------- Self-checks of the helpers ----------

def test_visible_text_includes_meta_description():
    root = parse('<html><head><meta name="description" content="Available now, 3 seconds"></head></html>')
    assert "available now" in visible_text(root).lower()


def test_string_extractors():
    assert css_strings('a::before { content: "x" / ""; } /* content: "no" */') == ["x", ""]
    assert js_strings("""var a = 'it\\'s', b = "q", c = `t`;""") == ["it\\'s", "q", "t"]
