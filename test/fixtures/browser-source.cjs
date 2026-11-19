const url = 'https://up.codes/viewer/california/example-code-2022/chapter/1/general#100.1';
const html = `<!doctype html><meta charset="utf-8"><title>Example Building Code 2022 | Viewer</title>
  <header><span>Adopts With Amendments</span><h1>Chapter 1 General</h1></header>
  <main><section id="capture"><h2>100.1 Example</h2><p>One <i>italic phrase</i> and a <sup>2</sup>.</p>
  <h3>(A) Subsection</h3><p>Use <b>exact</b> words.</p><table><caption>Example table</caption>
  <thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>Left</td><td>Right</td></tr></tbody></table>
  <p>Final paragraph.</p></section><h2>100.2 Adjacent section</h2></main>`;
const select = `(() => { const range=document.createRange();range.selectNodeContents(document.getElementById('capture'));
  getSelection().removeAllRanges();getSelection().addRange(range); })()`;
module.exports = { url, html, select };
