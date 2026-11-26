/* 字幕排版 / 自适应字号纯逻辑（页面与 node 测试共用）。
 *
 * 规则：
 *  - 字号范围 24～72 像素，只取整数；fitText 返回能完整排下的最大字号。
 *  - 最多两行；文本中的显式换行（\n）原样保留并计入行数。
 *  - 英文单词（以及数字/下划线标识符）是不可拆分的原子；放不下时整体换行。
 *  - CJK 字符与标点按字为单位，允许在任意两个字符间断行。
 *  - 宽度/高度通过注入的 measurer 计算：
 *      measurer.width(text, px)      -> 该字号下文本排版宽度（实际字体度量）
 *      measurer.lineHeightPx(px)     -> 该字号下行盒高度（可选，默认 1.3em）
 *    浏览器端用 Canvas + 投屏页真实 font-family/font-weight 实现。
 *
 * resolve() 实现“缩框不跳字号”的黏滞规则：原字号仍排得下就维持，
 * 否则重新求当前可用的最大字号。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FitLogic = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MIN_FONT = 24;
  var MAX_FONT = 72;
  var MAX_LINES = 2;
  var LINE_HEIGHT_FACTOR = 1.3;
  var EPS = 0.5; // 像素容差：真实字体度量的亚像素舍入

  /* CJK / 假名 / 谚文按“每个字符都可断行”处理。 */
  function isCjk(ch) {
    var code = ch.charCodeAt(0);
    return (
      (code >= 0x2e80 && code <= 0x2eff) || // CJK 部首补充
      (code >= 0x2f00 && code <= 0x2fdf) || // 康熙部首
      (code >= 0x3040 && code <= 0x30ff) || // 平假名/片假名
      (code >= 0x3400 && code <= 0x4dbf) || // 扩展 A
      (code >= 0x4e00 && code <= 0x9fff) || // CJK 统一表意文字
      (code >= 0xf900 && code <= 0xfaff) || // 兼容表意文字
      (code >= 0xac00 && code <= 0xd7af)    // 谚文音节
    );
  }

  function isLetterOrNumber(ch) {
    return /[\p{L}\p{N}]/u.test(ch);
  }

  /* 把一个自然段（不含 \n）切成原子 token。
   * token.spaceBefore 表示它前面是否有空白（换行时空白丢弃）。 */
  function tokenizeParagraph(p) {
    var tokens = [];
    var pendingSpace = false;
    var i = 0;
    while (i < p.length) {
      var ch = p.charAt(i);
      if (ch === " " || ch === "\t" || ch === "　" || ch === " ") {
        pendingSpace = true;
        i++;
        continue;
      }
      if (isCjk(ch)) {
        tokens.push({ text: ch, spaceBefore: pendingSpace });
        pendingSpace = false;
        i++;
        continue;
      }
      if (isLetterOrNumber(ch)) {
        var j = i + 1;
        while (j < p.length) {
          var c = p.charAt(j);
          // 注意：\p{L} 也覆盖汉字，词内连续扫描必须在 CJK 字符前停下，
          // 否则 "Hello世界" 会被整个当成不可拆 token，CJK 无法逐字换行。
          if (isLetterOrNumber(c) && !isCjk(c)) { j++; continue; }
          // 词内连字符/撇号/下划线：两侧都是非 CJK 字母数字时视为词的一部分
          if ((c === "'" || c === "’" || c === "-" || c === "_") &&
              j + 1 < p.length &&
              isLetterOrNumber(p.charAt(j + 1)) && !isCjk(p.charAt(j + 1))) {
            j += 2;
            continue;
          }
          break;
        }
        tokens.push({ text: p.slice(i, j), spaceBefore: pendingSpace });
        pendingSpace = false;
        i = j;
        continue;
      }
      // 标点/其他字符：自身为原子，前后均可断行
      tokens.push({ text: ch, spaceBefore: pendingSpace });
      pendingSpace = false;
      i++;
    }
    return tokens;
  }

  /* 贪心排版一个自然段。
   * 返回 { ok:true, lines } 或 { ok:false, lines, badToken }（存在整词超宽）。 */
  function wrapParagraph(p, maxWidth, px, measureWidth, eps) {
    if (p === "") return { ok: true, lines: [""] };
    var toks = tokenizeParagraph(p);
    var lines = [];
    var line = "";
    for (var k = 0; k < toks.length; k++) {
      var tk = toks[k];
      var sep = line !== "" && tk.spaceBefore ? " " : "";
      var candidate = line + sep + tk.text;
      if (measureWidth(candidate, px) <= maxWidth + eps) {
        line = candidate;
        continue;
      }
      if (line !== "") lines.push(line);
      if (measureWidth(tk.text, px) > maxWidth + eps) {
        return { ok: false, lines: lines, badToken: tk.text };
      }
      line = tk.text;
    }
    lines.push(line);
    return { ok: true, lines: lines };
  }

  function getEps(opts) {
    return opts && typeof opts.eps === "number" ? opts.eps : EPS;
  }

  /* 在指定整数字号下完整排版。返回：
   * { fits, lines, lineCount, width, height, lineHeight, reason, badToken } */
  function layoutText(text, maxWidth, maxHeight, px, measurer, opts) {
    var eps = getEps(opts);
    var measureWidth = measurer.width;
    var lineHeight = typeof measurer.lineHeightPx === "function"
      ? measurer.lineHeightPx(px)
      : px * LINE_HEIGHT_FACTOR;

    var normalized = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
    // 结尾单个换行不额外制造空行（服务端也会 strip 首尾空白）
    if (normalized.charAt(normalized.length - 1) === "\n") {
      normalized = normalized.slice(0, -1);
    }
    var paragraphs = normalized.split("\n");
    var lines = [];
    var badToken = null;
    for (var i = 0; i < paragraphs.length; i++) {
      var res = wrapParagraph(paragraphs[i], maxWidth, px, measureWidth, eps);
      if (!res.ok) {
        lines = lines.concat(res.lines);
        badToken = res.badToken;
        break;
      }
      lines = lines.concat(res.lines);
    }

    var widest = 0;
    for (var j = 0; j < lines.length; j++) {
      widest = Math.max(widest, measureWidth(lines[j], px));
    }
    var height = lines.length * lineHeight;
    var fits = !badToken &&
      lines.length <= MAX_LINES &&
      widest <= maxWidth + eps &&
      height <= maxHeight + eps;

    var reason = null;
    if (!fits) {
      if (badToken) reason = "unbreakable-token";
      else if (lines.length > MAX_LINES) reason = "too-many-lines";
      else reason = "box-too-small";
    }
    return {
      fits: fits,
      lines: lines,
      lineCount: lines.length,
      width: widest,
      height: height,
      lineHeight: lineHeight,
      reason: reason,
      badToken: badToken
    };
  }

  function fitsAt(text, maxWidth, maxHeight, px, measurer, opts) {
    if (typeof px !== "number" || !isFinite(px) || px <= 0) return false;
    if (!(maxWidth > 0) || !(maxHeight > 0)) return false;
    return layoutText(text, maxWidth, maxHeight, px, measurer, opts).fits;
  }

  /* 求 [min,max] 内能完整排下的最大整数字号；都不行则 fontSize=null + overflow。 */
  function fitText(text, maxWidth, maxHeight, measurer, opts) {
    opts = opts || {};
    var min = opts.min || MIN_FONT;
    var max = opts.max || MAX_FONT;
    if (!(maxWidth > 0) || !(maxHeight > 0) || !measurer ||
        typeof measurer.width !== "function") {
      return { fontSize: null, overflow: true, reason: "bad-measure", lines: [] };
    }
    for (var px = max; px >= min; px--) {
      var lay = layoutText(text, maxWidth, maxHeight, px, measurer, opts);
      if (lay.fits) {
        return {
          fontSize: px,
          lines: lay.lines,
          width: lay.width,
          height: lay.height,
          lineHeight: lay.lineHeight
        };
      }
    }
    var minLayout = layoutText(text, maxWidth, maxHeight, min, measurer, opts);
    return {
      fontSize: null,
      overflow: true,
      reason: minLayout.reason || "no-fit",
      badToken: minLayout.badToken,
      lines: minLayout.lines,
      minLayout: minLayout
    };
  }

  /* 窗口/字幕框变动时的黏滞决策：
   * previousPx 仍排得下 -> 维持原字号（sticky:true）；
   * 否则重求最大可用字号；24px 也不行 -> {fontSize:null, overflow:true}。 */
  function resolve(text, maxWidth, maxHeight, measurer, previousPx, opts) {
    if (previousPx != null &&
        fitsAt(text, maxWidth, maxHeight, previousPx, measurer, opts)) {
      var lay = layoutText(text, maxWidth, maxHeight, previousPx, measurer, opts);
      return { fontSize: previousPx, lines: lay.lines, sticky: true };
    }
    var f = fitText(text, maxWidth, maxHeight, measurer, opts);
    if (f.fontSize != null) {
      return { fontSize: f.fontSize, lines: f.lines, sticky: false };
    }
    return {
      fontSize: null,
      overflow: true,
      reason: f.reason,
      badToken: f.badToken,
      lines: f.lines || []
    };
  }

  return {
    MIN_FONT: MIN_FONT,
    MAX_FONT: MAX_FONT,
    MAX_LINES: MAX_LINES,
    LINE_HEIGHT_FACTOR: LINE_HEIGHT_FACTOR,
    isCjk: isCjk,
    tokenizeParagraph: tokenizeParagraph,
    layoutText: layoutText,
    fitsAt: fitsAt,
    fitText: fitText,
    resolve: resolve
  };
});
