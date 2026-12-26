import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { buildUserInput, mergeWithdrawnDraft } from "../public/js/attachments.js";
import { mediaPathsInText } from "../public/js/reply-media.js";
import { sharedMedia } from "../public/js/shared-media.js";
import { agentMessageText, isImageReference, itemImageReferences, localDownloadUrl, localImageUrl, parseFileReference, questionAnswerText, questionReplies, renderAssistantMarkdown, renderItemImages, renderQuestionSummary } from "../public/rendering.js";

describe("提问卡片", () => {
  const question = {id:"q", type:"agentMessage", phase:"final_answer", delivery:"async",
    questions:[{title:"卡顿主要出现在什么时候？", options:["打开列表", "切换会话", "翻历史记录"]}]};
  const reply = text => ({type:"userMessage", content:[{type:"text", text}]});

  test("旧会话的单选和下一轮才提交的回答都能匹配，普通追问和附件不算回答", () => {
    const answer = reply("切换会话");
    const [pair] = questionReplies([question, {type:"commandExecution"}, answer]);
    assert.deepEqual(pair.values, ["切换会话"]);
    assert.deepEqual(questionReplies([answer], [question]), [pair]);
    assert.deepEqual(questionReplies([question, reply("再看一下"), answer]), []);
    assert.deepEqual(questionReplies([question, {...answer, content:[...answer.content, {type:"localImage"}]}]), []);
    const html = renderQuestionSummary(question.questions, pair.values);
    assert.match(html, /<details [^>]*><summary>.*切换会话<\/span><\/span><\/summary>/);
    assert.match(html, /<li class="question-answer">.*切换会话<\/span><\/li>/);
    assert.doesNotMatch(html.split("</summary>")[0], /打开列表|翻历史记录/);
  });

  test("自定义和多题回答按题目还原，说明和答案只作为文字，保密答案不显示", () => {
    const questions = [{title:"哪个页面？", options:[{label:"列表", description:"<列表说明>"}]}, {title:"补充\n说明？"}];
    const values = ["<详情>", "有时卡顿"];
    for (const count of [1, 2]) {
      const group = questions.slice(0, count), expected = values.slice(0, count);
      const text = questionAnswerText(group, expected);
      const [pair] = questionReplies([{...question, questions:group}, reply(text)]);
      assert.deepEqual(pair.values, expected);
    }
    const html = renderQuestionSummary(questions, values);
    assert.match(html, /&lt;详情&gt;/);
    assert.match(html, /&lt;列表说明&gt;/);
    assert.doesNotMatch(renderQuestionSummary([{question:"验证", isSecret:true}], ["不可显示"]), /不可显示/);
  });
});

test("撤回时保留新草稿，跨窗口从完整消息还原图片、文件和技能", () => {
  const image = {source:"attachment", title:"图.png", path:"/uploads/attachment-AbC123/图.png"};
  const file = {source:"attachment", title:"说明.pdf", path:"/uploads/attachment-def456/说明.pdf"};
  const current = {text:"正在写的内容", mentions:[image]};
  const original = {text:"/指令 参数", mentions:[file]};
  const text = "排队的正文".repeat(100);
  const input = [...buildUserInput(text, [image, file]), {type:"skill", name:"skill", path:"skill.md"}];
  assert.deepEqual(mergeWithdrawnDraft(current, original, input),
    {text:"正在写的内容\n\n/指令 参数", mentions:[image, file]});
  const recovered = mergeWithdrawnDraft(current, null, input);
  assert.equal(recovered.text, "正在写的内容\n\n" + text);
  assert.deepEqual(recovered.mentions.slice(0, 2), [image, file]);
  assert.equal(recovered.mentions[2].name, "skill");
  assert.deepEqual(mergeWithdrawnDraft({text:"", mentions:[]}, null, buildUserInput("", [image])),
    {text:"", mentions:[image]});
});

describe("assistant Markdown rendering", () => {
  test("renders headings, lists and copyable highlighted code blocks", () => {
    const codeText = html => html.match(/<code class="language-[^"]+">([\s\S]*?)<\/code>/)[1]
      .replace(/<span class="syntax-\w+">|<\/span>/g, "");
    const html = renderAssistantMarkdown("## Result\n\n- one\n- two\n\n```ts\nconst x = 1 < 2;\n```");
    assert.ok(html.includes("<h2>Result</h2>"));
    assert.ok(html.includes("<li>one</li>"));
    assert.match(html, /<button class="code-copy"[^>]*aria-label="复制代码"/);
    assert.ok(html.includes('<span class="syntax-keyword">const</span>'));
    assert.ok(html.includes('class="language-ts"'));
    assert.equal(codeText(html), "const x = 1 &lt; 2;");

    const shell = renderAssistantMarkdown('```\n(\n  set -e\n  export PATH="$HOME/.local/bin:$PATH"\n)\n```');
    assert.ok(shell.includes('class="language-shell"'));
    assert.ok(shell.includes('<span class="syntax-command">set</span>'));
    assert.ok(shell.includes('<span class="syntax-variable">$HOME</span>'));
    assert.equal(codeText(shell), '(\n  set -e\n  export PATH=&quot;$HOME/.local/bin:$PATH&quot;\n)');
  });

  test("preserves inline and display formulas as text", () => {
    const html = renderAssistantMarkdown("Inline $E=mc^2$ and display:\n\n$$\\int_0^1 x^2 dx$$");
    assert.ok(html.includes("$E=mc^2$"));
    assert.ok(html.includes("$$\\int_0^1 x^2 dx$$"));
  });

  test("preserves Codex \\(...\\) and \\[...\\] LaTeX delimiters", () => {
    const html = renderAssistantMarkdown("已定义：\n\\[\n\\rho=\\frac{|I|}{I_{\\mathrm{lim}}}\n\\]\n\n\\(\\rho\\) 越接近 1。");
    assert.ok(html.includes("\\]"));
    assert.ok(html.includes("\\)"));
    assert.ok(html.includes("越接近 1"));
  });

  test("leaves \\(...\\) inside code spans and fences untouched", () => {
    const html = renderAssistantMarkdown("`\\(x\\)` 保持原样\n\n```\n\\[y\\]\n```");
    assert.ok(html.includes("\\(x\\)"));
    assert.ok(html.includes("\\[y\\]"));
  });

  test("bolds Chinese text against adjacent CJK without needing a space", () => {
    const html = renderAssistantMarkdown("**首轮可以用 T16。**原 sim 保留样本。\n\n原**“重点”**后文");
    assert.ok(html.includes("<strong>首轮可以用 T16。</strong>原 sim"));
    assert.ok(html.includes("原<strong>“重点”</strong>后文"));
    assert.ok(!html.includes("**"));
  });

  test("keeps bold inside code and leaves English emphasis unchanged", () => {
    const html = renderAssistantMarkdown("`**不该加粗**`\n\n```\n**块内**\n```\n\n**bold**text");
    assert.ok(html.includes("**不该加粗**"));
    assert.ok(html.includes("**块内**"));
    assert.ok(html.includes("<strong>bold</strong>text"));
  });

  test("does not allow raw script or javascript links", () => {
    const html = renderAssistantMarkdown('<script>alert(1)</script> [bad](javascript:alert(1))');
    assert.ok(!html.includes("<script"));
    assert.ok(!html.includes("javascript:"));
    assert.ok(html.includes("&lt;script&gt;"));
  });

  test("keeps dollar amounts as text rather than math", () => {
    const html = renderAssistantMarkdown("The price is $5 and the total is $10.");
    assert.ok(html.includes("$5"));
  });

  test("normalizes structured agent output without changing streamed text", () => {
    assert.equal(agentMessageText({ text: "Direct message" }), "Direct message");
    assert.equal(agentMessageText({ content: [{ type: "text", text: "Part one" }, { type: "output_text", text: " and two" }] }), "Part one and two");
    assert.equal(agentMessageText({ content: [{ type: "text", value: "Fallback" }] }, "Previous output"), "Fallback");
  });

  test("hides internal memory metadata and renders Codex output citations as downloads", () => {
    const source = `Workbook ready.\n\n:codex-file-citation{path="/Users/home/Downloads/旅行 计划.xlsx" purpose="output" artifact_kind="workbook"}\n\n<oai-mem-citation>\n<citation_entries>\nMEMORY.md:158-189|note=[internal note]\n</citation_entries>\n<rollout_ids>\n019fc280-1ca5-7e50-934b-ad65b18d398c\n</rollout_ids>\n</oai-mem-citation>`;
    const text = agentMessageText({ text: source });
    const html = renderAssistantMarkdown(source, { cwd: "/Users/home" });
    assert.equal(text, 'Workbook ready.\n\n:codex-file-citation{path="/Users/home/Downloads/旅行 计划.xlsx" purpose="output" artifact_kind="workbook"}');
    assert.ok(html.includes('class="file-citation file-download"'));
    assert.ok(html.includes('data-file-download="/Users/home/Downloads/旅行 计划.xlsx"'));
    assert.ok(html.includes('download="旅行 计划.xlsx"'));
    assert.ok(!html.includes("codex-file-citation"));
    assert.ok(!html.includes("MEMORY.md"));
    assert.ok(!html.includes("oai-mem-citation"));
    assert.ok((renderAssistantMarkdown('`:codex-file-citation{path="/tmp/literal.xlsx" purpose="output"}`')).includes('codex-file-citation'));
  });

  test("renders file citations separately from external links", () => {
    const html = renderAssistantMarkdown("Changed [app.js](/Users/home/Projects/codex-webui/public/app.js:186-199) and [docs](https://example.com/docs).");
    assert.deepEqual(parseFileReference("/Users/home/Projects/codex-webui/public/app.js:186-199"), { path: "/Users/home/Projects/codex-webui/public/app.js", lineStart: 186, lineEnd: 199 });
    assert.equal(parseFileReference("https://example.com/docs"), null);
    assert.ok(html.includes('class="file-citation"'));
    assert.ok(html.includes('data-file-reference="/Users/home/Projects/codex-webui/public/app.js"'));
    assert.ok(html.includes('data-file-line-start="186"'));
    assert.ok(html.includes('data-file-line-end="199"'));
    assert.ok(html.includes('href="https://example.com/docs" target="_blank" rel="noopener noreferrer"'));
  });

  test("downloads local files without line numbers and preserves sandbox links", () => {
    const html = renderAssistantMarkdown("[report](sandbox:/tmp/generated%20report.pdf) [source](/tmp/source.ts:12)", { cwd: "/tmp/project" });
    assert.deepEqual(parseFileReference("sandbox:/tmp/generated%20report.pdf"), { path: "/tmp/generated%20report.pdf", lineStart: null, lineEnd: null });
    assert.equal(localDownloadUrl("/tmp/generated%20report.pdf", "/tmp/project"), "/api/files/download?path=%2Ftmp%2Fgenerated%2520report.pdf&cwd=%2Ftmp%2Fproject");
    assert.ok(html.includes('class="file-citation file-download"'));
    assert.ok(html.includes('data-file-download="/tmp/generated%20report.pdf"'));
    assert.ok(html.includes('href="/api/files/download?path=%2Ftmp%2Fgenerated%2520report.pdf&amp;cwd=%2Ftmp%2Fproject"'));
    assert.ok(html.includes('download="generated report.pdf"'));
    assert.ok(html.includes('class="file-citation" href="#file-reference" data-file-reference="/tmp/source.ts" data-file-line-start="12"'));
  });

  test("local movie links open the player and keep a download URL without embedding remote media", () => {
    const html = renderAssistantMarkdown("[成片](renders/成片.MP4) ![预览](sandbox:/tmp/clip%201.mov) [外部](https://example.com/x.mp4) `[代码](clip.webm)`", {cwd:"/tmp"});
    assert.equal(html.match(/data-video-src=/g)?.length, 2);
    assert.ok(html.includes('data-video-src="/api/videos/local?path=renders%2F%E6%88%90%E7%89%87.MP4&amp;cwd=%2Ftmp"'));
    assert.ok(html.includes('href="/api/files/download?path=%2Ftmp%2Fclip%25201.mov&amp;cwd=%2Ftmp"'));
    assert.ok(html.includes('download="clip 1.mov"'));
    assert.ok(html.includes('href="https://example.com/x.mp4" target="_blank"'));
    assert.ok(!html.includes("<img"));
    for (const path of ["clip.webm", "clip.ogv", "clip.m4v"]) assert.equal(parseFileReference(path)?.path, path);
  });

  test("routes local Markdown images through the authenticated image endpoint", () => {
    const html = renderAssistantMarkdown("![Screenshot](/tmp/codex-preview.png)", { cwd: "/tmp/project" });
    assert.equal(isImageReference("/tmp/codex-preview.png"), true);
    assert.equal(localImageUrl("/tmp/codex-preview.png", "/tmp/project"), "/api/images/local?path=%2Ftmp%2Fcodex-preview.png&cwd=%2Ftmp%2Fproject");
    assert.ok(html.includes('class="message-image-button"'));
    assert.ok(html.includes('data-image-path="/tmp/codex-preview.png"'));
    assert.ok(html.includes('src="/api/images/local?path=%2Ftmp%2Fcodex-preview.png&amp;cwd=%2Ftmp%2Fproject"'));
    assert.ok(!html.includes('src="/tmp/codex-preview.png"'));
  });

  test("makes local and remote image citations viewable while normal local files are downloadable", () => {
    const html = renderAssistantMarkdown("[local](/tmp/result.webp) [remote](https://example.com/result.jpg) [code](/tmp/result.ts)", { cwd: "/tmp" });
    assert.ok(html.includes('class="file-citation image-citation"'));
    assert.ok(html.includes('data-image-src="/api/images/local?path=%2Ftmp%2Fresult.webp&amp;cwd=%2Ftmp"'));
    assert.ok(html.includes('href="https://example.com/result.jpg" target="_blank" rel="noopener noreferrer" class="image-citation"'));
    assert.ok(html.includes('class="file-citation file-download" href="/api/files/download?path=%2Ftmp%2Fresult.ts&amp;cwd=%2Ftmp"'));
  });

  test("extracts structured agent and generated-image references", () => {
    const item = {
      type: "agentMessage",
      content: [
        { type: "output_text", text: "Rendered result" },
        { type: "output_image", image_url: { url: "/tmp/result.png" }, alt: "Result" },
        { type: "image", path: "/tmp/second.webp" },
      ],
    };
    assert.deepEqual(itemImageReferences(item), [
      { source: "/tmp/result.png", title: "Result" },
      { source: "/tmp/second.webp", title: "second.webp" },
    ]);
    assert.ok((renderItemImages({ type: "imageGeneration", src: "https://example.com/generated" })).includes('data-image-src="https://example.com/generated"'));
  });

  test("collects local stills in prose and inline code, excluding video, API and web URLs", () => {
    assert.deepEqual(mediaPathsInText('预览：/tmp/帧.png、“./渲染 02.WEBP”，/tmp/帧.png。file:///tmp/a.jpg clip.mp4', 'image'),
      ['/tmp/帧.png', './渲染 02.WEBP', '/tmp/a.jpg']);
    assert.deepEqual(mediaPathsInText('renders/Final 3.png', 'image', true), ['renders/Final 3.png']);
    assert.deepEqual(mediaPathsInText('https://example.com/a.jpg //example.com/a.jpg /api/test.jpg clip.mov', 'image'), []);
    assert.deepEqual(mediaPathsInText('still.jpg sandbox:/tmp/video.mov', 'video'), ['/tmp/video.mov']);
  });

  test("recognizes shared previews in old replies, links and inline code without loading remote URLs", () => {
    const windows = "\\\\192.0.2.7\\blender\\projects\\喵趣\\preview\\still\\v07\\喵趣_shot2_右俯45度_0001.png";
    const mac = "smb://100.64.0.7/blender/projects/喵趣/片段%2001.mp4";
    const finder = "/Volumes/blender/projects/喵趣/片段 01.mp4";
    const linux = "/mnt/ssd/blender/projects/喵趣/预览.png";
    assert.deepEqual(mediaPathsInText(windows, "image", true), [windows]);
    assert.deepEqual(mediaPathsInText("预览：" + windows + "、" + linux, "image"), [windows, linux]);
    assert.deepEqual(mediaPathsInText(mac + " “" + finder + "”", "video"), [mac, finder]);
    assert.equal(sharedMedia(mac).relative, sharedMedia(finder).relative);
    assert.equal(sharedMedia("file:///Volumes/blender/projects/喵趣/片段%2001.mp4").relative, "喵趣/片段 01.mp4");
    const html = renderAssistantMarkdown("![图](" + windows + ") [成片](" + mac + ")");
    assert.ok(html.includes('data-image-path="' + windows + '"'));
    assert.ok(html.includes('src="/api/images/local?path=' + encodeURIComponent(windows) + '&amp;thumbnail=1"'));
    assert.ok(html.includes('data-video-src="/api/videos/local?path=' + encodeURIComponent(mac) + '"'));
    assert.ok(html.includes('href="/api/files/download?path=' + encodeURIComponent(mac) + '"'));
    assert.ok(html.includes('download="片段 01.mp4"'));
    assert.doesNotMatch(html, /(?:src|href)="(?:smb:|file:|\\\\)/);
    for (const path of ["smb://user@host/blender/projects/x.png", "//host/other/projects/x.png", "/Volumes/blender/projects/../x.png",
      "smb://host/blender/projects/../x.png", "\\\\host\\blender\\projects\\%2e%2e\\x.png"]) {
      assert.deepEqual(mediaPathsInText(path, "image", true), []);
    }
  });

  test("binds saved images to the current conversation and keeps embedded generation data as backup", () => {
    const savedPath = '/home/user/.codex/generated_images/abc/预览 1.png';
    const result = 'iVBORw0KGgo=';
    const html = renderItemImages({type:'imageGeneration', savedPath, result}, {threadId:'abc'});
    assert.equal(html.match(/<img /g)?.length, 1);
    assert.ok(html.includes('threadId=abc&amp;thumbnail=1'));
    assert.ok(html.includes('data-image-fallback="data:image/png;base64,' + result + '"'));
    const link = renderAssistantMarkdown('[原图](sandbox:' + savedPath.replace(' ', '%20') + ')', {threadId:'abc'});
    assert.ok(link.includes('data-image-path="' + savedPath + '"'));
    assert.ok(link.includes('threadId=abc'));
    assert.deepEqual(itemImageReferences({type:'imageGeneration', result:{base64:result}}),
      [{source:'data:image/png;base64,' + result, title:'生成图片'}]);
    assert.equal(renderItemImages({type:'imageGeneration', result:'javascript:alert(1)'}), '');
    assert.equal(renderItemImages({type:'commandExecution', result:savedPath}), '');
  });
});
