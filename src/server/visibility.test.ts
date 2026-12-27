import assert from 'node:assert/strict';
import test from 'node:test';
import { parse, serialize } from 'parse5';
import { markStaticVisibility } from './visibility.ts';
import { extractPage } from './extract.ts';
import { assessBody } from './document-body.ts';

const url = 'https://example.org/terms';
function evaluate(css: string, attrs: string, extra = '', doctype = '<!doctype html>') {
  const tree = parse(doctype + '<style>' + css + '</style><h1><a href="/terms"><span ' + attrs + '>旧版</span>新版</a></h1>' + extra);
  const before = serialize(tree);
  if (!markStaticVisibility(tree)) {
    assert.equal(serialize(tree), before, '不完整的样式信息不得部分改写文档');
    return 'unknown';
  }
  return /<span[^>]* hidden="">/.test(serialize(tree)) ? 'hidden' : 'visible';
}

test('精确匹配类名、ID 和选择器列表，识别 quirks 模式和 HTML 空白字符', () => {
  const css = '.old, #outdated {display:none}';
  assert.equal(evaluate(css, 'class="old"'), 'hidden');
  assert.equal(evaluate(css, 'class="older"'), 'visible');
  assert.equal(evaluate(css, 'class="tab old"'), 'hidden');
  assert.equal(evaluate(css, 'class="tab\u00a0old"'), 'visible');
  assert.equal(evaluate(css, 'id="outdated"'), 'hidden');
  assert.equal(evaluate(css, 'class="OLD"'), 'visible');
  assert.equal(evaluate(css, 'class="OLD"', '', ''), 'hidden');
});

test('优先级按 important、选择器权重、文档顺序确定，不依赖类名排列', () => {
  const attrs = 'class="new old" id="ver"';
  assert.equal(evaluate('.old{display:none;display:block}', attrs), 'visible');
  assert.equal(evaluate('.old{display:none!important;display:block}', attrs), 'hidden');
  assert.equal(evaluate('.old{display:none}.new{display:block}', attrs), 'visible');
  assert.equal(evaluate('.old{display:none ! IMPORTANT}.new{display:block}', attrs), 'hidden');
  assert.equal(evaluate('.old{display:none!important}.new{display:block!important}', attrs), 'visible');
  assert.equal(evaluate('#ver{display:block}.old{display:none}', attrs), 'visible');
  assert.equal(evaluate('#ver{display:block}.old{display:none!important}', attrs), 'hidden');
  assert.equal(evaluate('.old{display:none}', attrs, '<style>.old{display:block}</style>'), 'visible');
});

test('脚本、外部样式、条件样式和不确定的覆盖规则交由浏览器确认', () => {
  for (const extra of [
    '<script>change()</script>', '<link rel="stylesheet" href="/policy.css">',
    '<button aria-controls="old">查看</button>', '<p onclick="change()">切换</p>',
    '<style media="screen">.old{display:block}</style>', '<style>@import "more.css";</style>',
    '<style>@media screen {.old{display:block}}</style>', '<style>.old:hover{display:block}</style>',
    '<style>.old{animation-name:change}</style>', '<style>.old{display:var(--d)}</style>',
    '<style>.old{all:revert}</style>', '<style>.old{display:block</style>',
    '<style>.old{opacity:0}</style>', '<svg><style>.old{display:block}</style></svg>',
    '<meta http-equiv="Content-Security-Policy" content="style-src none">'
  ]) {
    assert.equal(evaluate('.old{display:none}', 'class="old"', extra), 'unknown', extra);
    const html = '<style>.old{display:none}</style><main><p class="old">旧条款。</p><p>现行条款。</p></main>' + extra;
    assert.equal(assessBody(extractPage(html, url)).state, 'needs-render', extra);
  }
  assert.equal(evaluate('.old{display:none}', 'class="old" style="display:block"'), 'unknown');
  assert.equal(evaluate('.old{visibility:hidden}.child{visibility:visible}', 'class="old"'), 'unknown');
});

test('静态处理同时保护正文、段落标题与链接，保留短条款和可见的新版本', () => {
  const html = '<style>.old,#retired{display:none}.current{display:block}</style>' +
    '<main><section id="retired"><a href="/old">旧版协议</a><p class="current">已取消条款。</p></section>' +
    '<h1><span class="old">旧版</span>服务协议</h1><p class="old current">可撤回授权。</p>' +
    '<p><a href="/info">详情<span class="old">不要收录</span></a></p></main>';
  const page = extractPage(html, url);
  assert.equal(assessBody(page).state, 'readable');
  assert.deepEqual(page.paragraphs.map(p => p.text), ['可撤回授权。', '详情']);
  assert.equal(page.paragraphs[0].section, '服务协议');
  assert.deepEqual(page.links, [{ url: 'https://example.org/info', label: '详情' }]);
});

test('嵌套行内不可见文字不能污染章节名和候选链接名', () => {
  const html = '<main><h1>撤回<span style="display:none">过期</span>授权</h1>' +
    '<p>查看<a href="/rights">个人<span style="visibility:hidden">失效</span>权利<i aria-hidden="true">↗</i></a>。</p></main>';
  const page = extractPage(html, url);
  assert.equal(page.paragraphs[0].section, '撤回授权');
  assert.equal(page.paragraphs[0].text, '查看个人权利。');
  assert.equal(page.links[0].label, '个人权利');
});

test('无法确定的目标规则请求计算样式，渲染后的快照只信任浏览器可见性', () => {
  for (const css of ['#old{visibility:hidden}.new{visibility:visible}', 'main .old{display:none}', '.old{opacity:0}', '.old{content-visibility:hidden}']) {
    const html = '<style>' + css + '</style><main><p id="old" class="old">旧版条款。</p><p>现行条款。</p></main>';
    assert.equal(assessBody(extractPage(html, url)).state, 'needs-render', css);
    assert.equal(assessBody(extractPage(html.replace('class="old"', 'hidden'), url, true), true).state, 'readable', css);
  }
  const unrelated = '<style>.menu .old{display:none}</style><main class="menu"><p class="older">现行条款。</p></main>';
  assert.equal(assessBody(extractPage(unrelated, url)).state, 'readable');
  const rendered = '<style>.old{display:none}</style><main><p class="old">恢复可见。</p></main>';
  assert.equal(extractPage(rendered, url, true).paragraphs[0].text, '恢复可见。');
});

test('整段读取的标题也应检查动态隐藏和透明度', () => {
  for (const fragment of [
    '<style>.old{display:none}</style><script src="/app.js"></script><h1><span class="old">旧版</span>协议</h1>',
    '<h1><span style="opacity:0">旧版</span>协议</h1>',
    '<p style="content-visibility:hidden">过期条款。</p>'
  ]) {
    assert.equal(assessBody(extractPage('<main>' + fragment + '<p>现行条款。</p></main>', url)).state, 'needs-render');
  }
});

test('同一行内样式中的重复声明考虑优先级及顺序', () => {
  const html = '<main><h1><span style="display:none;display:inline">现行</span>协议</h1>' +
    '<p style="display:none ! important;display:block">已过期。</p>' +
    '<p style="visibility:hidden;visibility:visible">有效条款。</p></main>';
  const page = extractPage(html, url);
  assert.equal(page.paragraphs[0].section, '现行协议');
  assert.deepEqual(page.paragraphs.map(p => p.text), ['有效条款。']);
});

test('注释不拼接 CSS 关键字，静态 visibility 只在没有覆盖时处理', () => {
  const page = extractPage('<style>/* 历史文档 */.old/**/{visibility:/**/hidden ! important} ' +
    '.promo{display/**/:none}.note{display:block}/* .note{display:none} */</style>' +
    '<main><p class="old">失效条款。</p><p class="promo">广告。</p><p class="note">现行条款。</p></main>', url);
  assert.equal(assessBody(page).state, 'readable');
  assert.deepEqual(page.paragraphs.map(p => p.text), ['现行条款。']);
  assert.equal(evaluate('.old{dis/**/play:none}', 'class="old"'), 'unknown');
  assert.equal(evaluate('.old{display:none}/*', 'class="old"'), 'unknown');
  assert.equal(evaluate('.old{visibility:hidden}', 'class="old"', '<style>.new{visibility:visible}</style>'), 'unknown');
  const override = '<style>.old{visibility:hidden}</style><main><p class="old">' +
    '<span style="visibility:visible">显示的例外条款。</span></p></main>';
  assert.equal(assessBody(extractPage(override, url)).state, 'needs-render');
});

test('伪元素和不匹配的复合选择器不影响正文，命中完整目标时仍须渲染', () => {
  const html = '<style>.title:after, .title::before, #content:before{display:none}' +
    '.panel.mobile,div.panel,#content.inactive{visibility:hidden}</style>' +
    '<main id="content"><h1 class="title">隐私声明</h1><p class="panel">现行条款。</p></main>';
  assert.equal(assessBody(extractPage(html, url)).state, 'readable');
  assert.equal(assessBody(extractPage(html.replace('class="panel"', 'class="mobile panel"'), url)).state, 'needs-render');
  assert.equal(assessBody(extractPage(html.replace('id="content"', 'id="content" class="inactive"'), url)).state, 'needs-render');
  assert.equal(assessBody(extractPage(html.replace('div.panel', 'p.panel'), url)).state, 'needs-render');
});
