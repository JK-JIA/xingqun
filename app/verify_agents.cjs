const { chromium } = require("playwright");
const assert = require("node:assert/strict");
(async () => {
  const b = await chromium.launch({ channel: "chrome" });
  try {
    const p = await b.newPage({ viewport: { width: 1320, height: 810 } });
    p.setDefaultTimeout(7000);
    const click = (name) =>
      p.getByRole("button", { name, exact: true }).first().click();
    const field = (name) => p.getByLabel(name, { exact: true });
    await p.goto(process.argv[2]);
    await click("注册新账号");
    await field("显示名称").fill("验证");
    await field("账号").fill("qa_verify");
    await field("密码").fill("test-password");
    await click("注册并进入");
    await p.waitForSelector("#addStaff");
    assert.equal(await p.locator(".sidefoot").getByText("AI 员工").count(), 0);
    await p.click("#preferences");
    await field("视频审核合格线").fill("76");
    await click("保存通用设置");
    await p.waitForSelector("#drawer", { state: "hidden" });
    for (const [name, tag] of [
      ["审核员", "review"],
      ["编剧", "writer"],
    ]) {
      await p.click("#preferences");
      assert.equal(await field("视频审核合格线").inputValue(), "76");
      await click("自定义模型");
      await click("添加模型");
      assert.equal(await field("API Key").inputValue(), "");
      assert.equal(await field("API Base URL").inputValue(), "");
      await field("API Base URL").fill(`https://${tag}.example.org/v1`);
      await field("API Key").fill("sample-" + tag);
      assert.equal(await field("API 格式").locator("option").count(), 4);
      assert.equal(
        await p
          .locator("#panel")
          .getByText(/本地工具|接入方式/)
          .count(),
        0,
      );
      await click("测试连接");
      await p
        .locator(".providerStatus")
        .filter({ hasText: "已连通" })
        .waitFor();
      await click("获取可用模型");
      await field("可用模型").selectOption(tag + "-model");
      await click("保存模型");
      await p
        .locator("#panel b")
        .filter({ hasText: tag + "-model" })
        .waitFor();
      await p
        .locator(".card")
        .filter({ hasText: tag + "-model" })
        .getByText("编辑")
        .click();
      assert.equal(await field("API Key").inputValue(), "");
      await p.click("#close");
      await p.click("#addStaff");
      await click(name);
      assert.equal(
        await p
          .locator("#panel")
          .getByText(/API Key|API Base URL|工作文件夹/)
          .count(),
        0,
      );
      await field("默认模型").selectOption({ label: tag + "-model" });
      assert.ok((await field("角色与规则").inputValue()).length > 10);
      await click("保存");
      await p
        .locator("#title")
        .getByText(name, { exact: true })
        .or(p.locator("#title").filter({ hasText: name }))
        .first()
        .waitFor();
    }
    await p.fill("#draft", "只在私聊中");
    await p.click("#send");
    assert.equal(await p.inputValue("#draft"), "");
    assert.equal(await p.locator(".mine .bubble").count(), 1);
    await p.fill("#draft", "正在编写下一条");
    await p.locator(".activity").filter({ hasText: "正在思考如何回复" }).waitFor();
    await p.locator(".bot .bubble").filter({ hasText: "剧本初稿" }).waitFor();
    assert.equal(await p.inputValue("#draft"), "正在编写下一条");
    assert.equal(await p.locator(".mine .bubble").count(), 1);
    await p.click("#newChat");
    await p.locator(".welcome").waitFor();
    assert.equal(await p.locator(".bubble").count(), 0);
    await p.click("#newGroup");
    await field("群名称").fill("双模型验证");
    await p.locator("#panel").getByRole("checkbox", { name: /编剧/ }).check();
    await p
      .locator("#panel")
      .getByRole("checkbox", { name: /审核员/ })
      .check();
    await click("创建群聊");
    await p.waitForSelector("#agents");
    await p.click("#agents");
    await p.setViewportSize({ width: 390, height: 844 });
    await p
      .locator("#panel .card")
      .filter({ hasText: "编剧" })
      .getByText("查看", { exact: true })
      .click();
    assert.equal(
      await p.locator("#panel :is(input,select,textarea)").count(),
      0,
    );
    assert.equal(
      await p
        .locator("#panel")
        .getByText(/编辑|writer-model|密钥|角色与规则/)
        .count(),
      0,
    );
    await p.click("#close");
    await p.click("#settings");
    await p.locator(".tile").filter({ hasText: "编剧" }).click();
    assert.equal(
      await p.locator("#panel :is(input,select,textarea)").count(),
      0,
    );
    await p.click("#close");
    await click("打开侧栏");
    await click("编辑 编剧");
    assert.equal(
      await field("默认模型").locator("option:checked").innerText(),
      "writer-model",
    );
    assert.ok(
      await p.evaluate(
        () => document.querySelector("#drawer").scrollWidth <= 390,
      ),
    );
    await p.click("#close");
    await p.locator(".room").filter({ hasText: "双模型验证" }).click();
    await p.fill("#draft", "@编剧 先写初稿，@审核员 复审。@编剧");
    await p.click("#send");
    const confirmation = await p.locator("#panel").innerText();
    assert.ok(
      confirmation.includes("1. 编剧") &&
        confirmation.includes("2. 审核员") &&
        !confirmation.includes("sample-"),
    );
    await p.keyboard.press("Escape");
    assert.match(await p.inputValue("#draft"), /先写初稿/);
    await p.click("#send");
    await click("确认并执行");
    assert.equal(await p.inputValue("#draft"), "");
    await p.fill("#draft", "下一条群聊草稿");
    await p.locator(".activity").filter({ hasText: /编剧.*1.2/ }).waitFor();
    await p.locator(".activity").filter({ hasText: /审核员.*2.2/ }).waitFor();
    assert.equal(await p.locator(".mine .bubble").count(), 1);
    await p.getByText("复审完成", { exact: true }).waitFor();
    assert.equal(await p.inputValue("#draft"), "下一条群聊草稿");
    assert.equal(await p.locator(".activity").count(), 0);
    assert.equal(await p.locator(".bot .bubble").count(), 2);
    assert.equal(await p.evaluate(() => document.body.scrollWidth), 390);
    await p.click("#workspace");
    await p
      .getByText(/编剧-回复-/)
      .first()
      .waitFor();
    await p
      .locator("#panel .line")
      .filter({ hasText: "编剧-回复-" })
      .getByText("引用")
      .click();
    assert.match(await p.locator("#chosen").innerText(), /编剧-回复-/);
    await p.locator("#chosen").click();
    await p.fill("#draft", "普通消息回执测试");
    await p.click("#send");
    await p.locator(".mine:not(.outgoing) .bubble").filter({hasText:"普通消息回执测试"}).waitFor();
    assert.equal(await p.inputValue("#draft"), "");
    let interrupted = 0, links = 0;
    await p.route("**/team/api", async route => {
      const req = route.request().postDataJSON();
      if (req.op === "send" && req.body.includes("v.douyin.com")) {
        links++;
        return route.fulfill({json:{error:"视频获取失败，未调用模型",rejected:true}});
      }
      if (req.op === "upload") return route.fulfill({json:{error:"文件无效",rejected:true}});
      if (req.op === "send" && req.body === "模拟网络中断") {
        interrupted++;
        return route.abort();
      }
      return route.continue();
    });
    await p.fill("#draft", "https://v.douyin.com/WZds8zr0p2I/ 分析视频 @编剧");
    await p.click("#send");
    await p.locator(".receipt.issue").filter({hasText:"未调用模型"}).waitFor();
    assert.equal(await p.locator("#drawer").isVisible(), false);
    assert.equal(await p.inputValue("#draft"), "");
    assert.equal(links, 1);
    await click("关闭提示");
    await p.fill("#draft", "@编剧 读取这个附件");
    await p.setInputFiles("#media", {name:"demo.mp4",mimeType:"video/mp4",buffer:Buffer.from("test")});
    await p.click("#send");
    assert.equal(await p.locator("#drawer").isVisible(), false);
    await p.locator(".receipt.issue").filter({hasText:"消息未发送"}).waitFor();
    await click("恢复到输入框");
    assert.match(await p.inputValue("#draft"), /读取这个附件/);
    assert.match(await p.innerText("#chosen"), /demo.mp4/);
    await p.click("#chosen");
    await p.fill("#draft", "模拟网络中断");
    await p.click("#send");
    await p.locator(".receipt.issue").filter({hasText:"结果待核对"}).waitFor();
    await click("核对发送状态");
    assert.equal(interrupted, 1);
    await click("关闭提示");
    console.log(
      "settings, mobile editor, read-only group profile and workspace reference passed",
    );
    console.log(
      "independent models, saved key hidden, ordered group handoff, mobile passed",
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
