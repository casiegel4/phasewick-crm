/* Chat Home safe markdown renderer (CHAT_HOME_ENABLED only).
   Exposes window.BDMarkdown = { parse, render, plainText }.
   parse() returns a plain AST (blocks/inlines) with no HTML strings — safe in Node tests.
   render() builds a DocumentFragment via createElement/textContent only (never assigns model text as HTML).
   Links are NOT rendered; raw HTML stays literal text. */
(function (root) {
  "use strict";

  var MAX_CHARS = 100000;

  function truncate(text) {
    var s = String(text == null ? "" : text);
    return s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) : s;
  }

  function toSidSet(knownSids) {
    if (!knownSids) return null;
    // Duck-type Set/array so vm-realm instanceof checks do not drop known sids in tests.
    if (typeof knownSids.forEach === "function") {
      var out = new Set();
      knownSids.forEach(function (v) { out.add(String(v)); });
      return out;
    }
    if (Array.isArray(knownSids)) return new Set(knownSids.map(String));
    return null;
  }

  function parseInlines(text, knownSids) {
    var out = [];
    var i = 0;
    var n = text.length;
    var buf = "";

    function flush() {
      if (buf) {
        out.push({ type: "text", value: buf });
        buf = "";
      }
    }

    while (i < n) {
      // inline code `...`
      if (text.charAt(i) === "`") {
        var codeEnd = text.indexOf("`", i + 1);
        if (codeEnd !== -1) {
          flush();
          out.push({ type: "code", value: text.slice(i + 1, codeEnd) });
          i = codeEnd + 1;
          continue;
        }
      }

      // bold **...**
      if (text.charAt(i) === "*" && text.charAt(i + 1) === "*") {
        var boldEnd = text.indexOf("**", i + 2);
        if (boldEnd !== -1) {
          flush();
          out.push({ type: "bold", children: parseInlines(text.slice(i + 2, boldEnd), knownSids) });
          i = boldEnd + 2;
          continue;
        }
        // unbalanced ** — drop the marker (the reader never sees a raw "**"), do not throw
        i += 2;
        continue;
      }

      // italic *...* (single asterisk; not the start of **)
      if (text.charAt(i) === "*" && text.charAt(i + 1) !== "*") {
        var j = i + 1;
        var italicEnd = -1;
        while (j < n) {
          if (text.charAt(j) === "*" && text.charAt(j + 1) !== "*") {
            italicEnd = j;
            break;
          }
          if (text.charAt(j) === "*" && text.charAt(j + 1) === "*") {
            j += 2;
            continue;
          }
          j++;
        }
        if (italicEnd !== -1 && italicEnd > i + 1) {
          flush();
          out.push({ type: "italic", children: parseInlines(text.slice(i + 1, italicEnd), knownSids) });
          i = italicEnd + 1;
          continue;
        }
      }

      // citation [S#]
      if (text.charAt(i) === "[") {
        var cite = text.slice(i).match(/^\[S(\d+)\]/);
        if (cite) {
          var sid = "S" + cite[1];
          if (knownSids && knownSids.has(sid)) {
            flush();
            out.push({ type: "cite", sid: sid, n: Number(cite[1]) });
            i += cite[0].length;
            continue;
          }
          // unknown id → plain text (fall through)
        }
      }

      buf += text.charAt(i);
      i++;
    }
    flush();
    return out;
  }

  // "- a", "* a", "• a" (optionally indented); "1. a" / "1) a" (optionally indented); "# Title" … "###### Title";
  // a rule line such as "---" or "***".
  var BULLET = /^\s*[-*•]\s+(.*)$/;
  var NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
  var HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
  var RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

  function parse(text, opts) {
    var knownSids = toSidSet(opts && opts.knownSids);
    var src = truncate(text);
    var lines = src.split(/\r?\n/);
    var blocks = [];
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];
      if (/^\s*$/.test(line) || RULE.test(line)) {
        i++;
        continue;
      }

      // A heading becomes a bold paragraph: no raw "#", and no heading elements in a chat bubble.
      var heading = line.match(HEADING);
      if (heading) {
        blocks.push({ type: "p", inlines: [{ type: "bold", children: parseInlines(heading[1], knownSids) }] });
        i++;
        continue;
      }

      var bullet = line.match(BULLET);
      if (bullet) {
        var ulItems = [];
        while (i < lines.length) {
          var bm = lines[i].match(BULLET);
          if (!bm) break;
          ulItems.push({ inlines: parseInlines(bm[1], knownSids) });
          i++;
        }
        blocks.push({ type: "ul", items: ulItems });
        continue;
      }

      var numbered = line.match(NUMBERED);
      if (numbered) {
        var olItems = [];
        while (i < lines.length) {
          var nm = lines[i].match(NUMBERED);
          if (!nm) break;
          olItems.push({ inlines: parseInlines(nm[1], knownSids) });
          i++;
        }
        blocks.push({ type: "ol", items: olItems });
        continue;
      }

      // paragraph: consecutive non-blank, non-list lines; single newlines → br
      var inlines = [];
      var first = true;
      while (i < lines.length) {
        var L = lines[i];
        if (/^\s*$/.test(L)) break;
        if (BULLET.test(L) || NUMBERED.test(L) || HEADING.test(L) || RULE.test(L)) break;
        if (!first) inlines.push({ type: "br" });
        var piece = parseInlines(L, knownSids);
        for (var k = 0; k < piece.length; k++) inlines.push(piece[k]);
        first = false;
        i++;
      }
      blocks.push({ type: "p", inlines: inlines });
    }

    return { type: "doc", blocks: blocks };
  }

  function inlinesToPlain(inlines) {
    var s = "";
    for (var i = 0; i < inlines.length; i++) {
      var n = inlines[i];
      if (n.type === "text") s += n.value;
      else if (n.type === "br") s += "\n";
      else if (n.type === "code") s += n.value;
      else if (n.type === "bold" || n.type === "italic") s += inlinesToPlain(n.children || []);
      else if (n.type === "cite") s += ""; // chips appear only in final markdown render
    }
    return s;
  }

  function plainText(text, opts) {
    var ast = typeof text === "object" && text && text.type === "doc" ? text : parse(text, opts);
    var parts = [];
    for (var i = 0; i < ast.blocks.length; i++) {
      var b = ast.blocks[i];
      if (b.type === "p") parts.push(inlinesToPlain(b.inlines || []));
      else if (b.type === "ul" || b.type === "ol") {
        var lines = [];
        for (var j = 0; j < (b.items || []).length; j++) {
          var prefix = b.type === "ol" ? j + 1 + ". " : "• ";
          lines.push(prefix + inlinesToPlain(b.items[j].inlines || []));
        }
        parts.push(lines.join("\n"));
      }
    }
    return parts.join("\n\n");
  }

  function renderInlines(parent, inlines, sidToNum) {
    for (var i = 0; i < inlines.length; i++) {
      var n = inlines[i];
      if (n.type === "text") {
        parent.appendChild(document.createTextNode(n.value));
      } else if (n.type === "br") {
        parent.appendChild(document.createElement("br"));
      } else if (n.type === "code") {
        var code = document.createElement("code");
        code.className = "ch-md-code";
        code.textContent = n.value;
        parent.appendChild(code);
      } else if (n.type === "bold") {
        var strong = document.createElement("strong");
        renderInlines(strong, n.children || [], sidToNum);
        parent.appendChild(strong);
      } else if (n.type === "italic") {
        var em = document.createElement("em");
        renderInlines(em, n.children || [], sidToNum);
        parent.appendChild(em);
      } else if (n.type === "cite") {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ch-cite";
        btn.setAttribute("data-sid", n.sid);
        var num = sidToNum && sidToNum[n.sid] != null ? sidToNum[n.sid] : n.n;
        btn.textContent = String(num);
        btn.setAttribute("aria-label", "Source " + num);
        parent.appendChild(btn);
      }
    }
  }

  function render(text, opts) {
    if (typeof document === "undefined") {
      throw new Error("BDMarkdown.render requires a document");
    }
    var ast = parse(text, opts);
    var sidToNum = (opts && opts.sidToNum) || null;
    var frag = document.createDocumentFragment();

    for (var i = 0; i < ast.blocks.length; i++) {
      var b = ast.blocks[i];
      if (b.type === "p") {
        var p = document.createElement("p");
        renderInlines(p, b.inlines || [], sidToNum);
        frag.appendChild(p);
      } else if (b.type === "ul" || b.type === "ol") {
        var list = document.createElement(b.type);
        list.className = "ch-answer-list";
        for (var j = 0; j < (b.items || []).length; j++) {
          var li = document.createElement("li");
          renderInlines(li, b.items[j].inlines || [], sidToNum);
          list.appendChild(li);
        }
        frag.appendChild(list);
      }
    }

    if (!ast.blocks.length) frag.appendChild(document.createElement("p"));
    return frag;
  }

  var api = { parse: parse, render: render, plainText: plainText, MAX_CHARS: MAX_CHARS };

  if (typeof root !== "undefined" && root) {
    root.BDMarkdown = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);
