/* 字幕自适应排版逻辑测试（node tests/fit_logic_test.js）
 * 运行：node tests/fit_logic_test.js
 *
 * 用确定性的“虚拟字体度量”验证排版规则；真实字体度量由浏览器 E2E 验证。
 */
"use strict";
const F = require("../app/static/fit_logic.js");

let failed = 0;
function check(name, cond, detail) {
  console.log(`[${cond ? "PASS" : "FAIL"}] ${name}` + (cond ? "" : `  (${detail || ""})`));
  if (!cond) failed++;
}
function eq(name, actual, expected) {
  check(name, actual === expected, `expected ${expected}, got ${actual}`);
}

/* 虚拟度量：CJK/全角 1em，字母数字 0.6em，空格 0.3em，其余 0.5em。 */
function unit(ch) {
  if (F.isCjk(ch)) return 1;
  if (/[A-Za-z0-9]/.test(ch)) return 0.6;
  if (ch === " ") return 0.3;
  return 0.5;
}
const measurer = {
  width(str, px) {
    let u = 0;
    for (const ch of str) u += unit(ch);
    return u * px;
  },
  lineHeightPx(px) { return px * 1.3; }
};

// 1. 极短文本 -> 上限 72，且为整数
{
  const r = F.fitText("OK", 1000, 400, measurer);
  eq("短文本取最大字号 72", r.fontSize, 72);
  check("字号为整数", Number.isInteger(r.fontSize));
}

// 2. 字号严格由宽度决定：10 个字母的整词宽 6px/字号，W=300 -> 50
{
  const r = F.fitText("ABCDEFGHIJ", 300, 400, measurer);
  eq("最大整数字号=50（51 即超宽）", r.fontSize, 50);
  check("结果在 24~72 内", r.fontSize >= 24 && r.fontSize <= 72);
}

// 3. 长英文单词在窄框内 24px 也排不下 -> overflow，且标记不可拆词
{
  const word = "A".repeat(40); // 24px 时宽 576
  const r = F.fitText(word, 200, 400, measurer);
  eq("超长单词窄框判定 overflow", r.fontSize, null);
  check("overflow=true", r.overflow === true);
  eq("原因=不可拆分 token", r.reason, "unbreakable-token");
  eq("回报肇事单词", r.badToken, word);
}

// 4. 长英文单词靠缩小字号可以排下：20 字符 -> 12px/字号，W=480 -> 40
{
  const word = "A".repeat(20);
  const r = F.fitText(word, 480, 400, measurer);
  eq("长单词缩到 40px 排下", r.fontSize, 40);
  eq("排版只有 1 行", r.lines.length, 1);
  eq("整词完整保留", r.lines[0], word);
}

// 5. 显式换行保留；3 个显式行 -> 超过两行上限，任何字号都失败
{
  const r2 = F.layoutText("第一行\n第二行", 1000, 400, 72, measurer);
  check("显式换行保留为两行", r2.fits && r2.lines.length === 2 &&
    r2.lines[0] === "第一行" && r2.lines[1] === "第二行", JSON.stringify(r2.lines));
  const r3 = F.fitText("a\nb\nc", 10000, 10000, measurer);
  eq("三个显式行 -> overflow", r3.fontSize, null);
  eq("原因=行数过多", r3.reason, "too-many-lines");
}

// 6. 自动换行最多两行：8 个单字母词在 W=60@24 下需 3 行
{
  const r = F.fitText("a b c d e f g h", 60, 10000, measurer);
  eq("自动换行超两行 -> overflow", r.fontSize, null);
  eq("原因=too-many-lines", r.reason, "too-many-lines");
  check("24px 排版行数确实>2",
    F.layoutText("a b c d e f g h", 60, 10000, 24, measurer).lineCount > 2);
}

// 7. 高度约束：固定两行、H=100 -> 最大 38（2*1.3*39=101.4>100）
{
  const r = F.fitText("line one\nline two", 10000, 100, measurer);
  eq("高度约束给 38px", r.fontSize, 38);
}

// 8. CJK 逐字换行：20 字在 W=240 时 24px 恰好两行，更大需三行
{
  const text = "字".repeat(20);
  const r = F.fitText(text, 240, 1000, measurer);
  eq("CJK 长文卡在 24px", r.fontSize, 24);
  eq("恰好两行", r.lines.length, 2);
  eq("每行 10 字", r.lines[0].length, 10);
}

// 8b. 无空格中英混排：英文词整体不拆，CJK 仍可逐字换行（不能被吞进拉丁 token）
{
  const toks = F.tokenizeParagraph("Hello世界");
  check("混排 token 切出 Hello + 世 + 界",
    toks.length === 3 && toks[0].text === "Hello" && toks[1].text === "世" && toks[2].text === "界",
    JSON.stringify(toks.map(t => t.text)));
  // 窄宽 90@24：Hello=72，加“世”=96 超宽 -> Hello 独占一行；“世界”在第二行
  const lay = F.layoutText("Hello世界", 90, 1000, 24, measurer);
  check("混排时 Hello 不被拆开且 CJK 处可断行",
    lay.lines.length === 2 && lay.lines[0] === "Hello" && lay.lines[1] === "世界" &&
    lay.badToken === null, JSON.stringify(lay.lines));
}

// 9. 英文单词不能从中间拆开
{
  const lay = F.layoutText("xxxxx superlongword yyyyy", 200, 1000, 24, measurer);
  check("greedy 排版无不可拆 token（行数超限可以）", lay.badToken === null, lay.reason);
  const allLines = lay.lines.join("\n");
  check("长单词完整出现在某一行", lay.lines.some(l => l.includes("superlongword")), allLines);
  check("没有任何一行从单词中间断开",
    lay.lines.every(l => !/superlong|longword/.test(l) || l.includes("superlongword")),
    allLines);
  // 更严格的不变量：每个空白分隔的英文词都必须完整等于某行内的一个 token
  const words = "xxxxx superlongword yyyyy".split(" ");
  const lineTokens = new Set(lay.lines.flatMap(l => l.split(" ")));
  check("每个英文词整体保留", words.every(w => lineTokens.has(w)), allLines);
}

// 10. resolve 黏滞：原字号仍排得下就不变；框缩小才降；极小框 overflow
{
  const text = "黏滞字号测试 Sticky Size";
  const big = F.resolve(text, 1200, 500, measurer, null);
  check("首次求到字号", big.fontSize >= 24, String(big.fontSize));
  const keep = F.resolve(text, 1200, 500, measurer, 60);
  eq("原 60px 仍排得下 -> 维持 60", keep.fontSize, 60);
  check("标记 sticky", keep.sticky === true);
  const shrink = F.resolve(text, 200, 300, measurer, 60);
  check("窄框下放弃 60 并缩到 <=40 的可用最大值",
    !shrink.overflow && shrink.fontSize < 60 && shrink.fontSize >= 24,
    JSON.stringify(shrink));
  const dead = F.resolve("A".repeat(80), 120, 100, measurer, 72);
  check("24px 也排不下 -> overflow", dead.overflow === true && dead.fontSize === null);
}

// 11. 任意输入不变量：返回字号为整数且在区间内，排版不超过两行
{
  const samples = [
    "Hello world",
    "Line1\nLine2",
    "混合 mixed 文本 English123",
    "a very very very long sentence with many ordinary words",
    "短",
    "",
    "tab\there",
    "hyphenated-state-word and don't-split"
  ];
  const boxes = [[800, 300], [300, 200], [120, 80], [1000, 60], [5000, 5000]];
  let invariantOk = true;
  let detail = "";
  for (const text of samples) {
    for (const [w, h] of boxes) {
      const r = F.fitText(text, w, h, measurer);
      if (r.fontSize != null) {
        if (!Number.isInteger(r.fontSize) || r.fontSize < 24 || r.fontSize > 72) {
          invariantOk = false; detail = "bad size " + r.fontSize;
        }
        const lay = F.layoutText(text, w, h, r.fontSize, measurer);
        if (lay.lineCount > 2 || !lay.fits) {
          invariantOk = false; detail = "chosen size does not fit: " + JSON.stringify(lay.reason);
        }
      }
    }
  }
  check("随机样本不变量（整数/区间/<=2 行/可排下）", invariantOk, detail);
}

// 12. 坏度量参数安全失败而不是抛异常
{
  const r = F.fitText("x", 0, 0, measurer);
  check("零尺寸框 -> overflow", r.overflow === true);
  const r2 = F.resolve("x", 100, 100, measurer, NaN);
  check("previousPx=NaN 时按新排版处理", r2.fontSize >= 24);
}

console.log(failed ? `== ${failed} 项失败 ==` : "== fit_logic 全部通过 ==");
process.exit(failed ? 1 : 0);
