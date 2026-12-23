const pw = require("playwright");
(async () => {
  const b = await pw.chromium.launch({ channel: "chrome" });
  let pages = [];
  try {
    const click = (p, t) =>
        p.getByRole("button", { name: t, exact: true }).first().click(),
      fill = (p, t, v) => p.getByLabel(t, { exact: true }).fill(v);
    async function reg(n) {
      const p = await b.newPage();
      pages.push(p);
      p.setDefaultTimeout(6500);
      p.on("pageerror", console.error);
      p.on("dialog", (d) => d.accept());
      await p.goto(process.argv[2]);
      await click(p, "注册新账号");
      await fill(p, "显示名称", n);
      await fill(p, "账号", n);
      await fill(p, "密码", "testing123456");
      await click(p, "注册并进入");
      await p.waitForSelector("#shell");
      return p;
    }
    const a = await reg("alpha"),
      z = await reg("bravo");
    async function createEmployee(p, name, id) {
      await p.click("#preferences");
      await click(p, "自定义模型");
      await click(p, "添加模型");
      await fill(p, "API Key", "test-" + id);
      await fill(p, "API Base URL", `https://${id}.example.org/v1`);
      await fill(p, "模型 ID", id);
      await click(p, "保存模型");
      await p.locator("#panel b").filter({ hasText: id }).waitFor();
      await p.click("#close");
      await p.click("#addStaff");
      await click(p, name);
      await click(p, "保存");
      await p.locator("#title").filter({ hasText: name }).waitFor();
    }
    await createEmployee(a, "项目助理", "assistant");
    await createEmployee(z, "编剧", "writer");
    await click(a, "新建群聊");
    await fill(a, "群名称", "测试项目");
    await a
      .locator("#panel")
      .getByRole("checkbox", { name: /项目助理/ })
      .check();
    await click(a, "创建群聊");
    await a.waitForSelector("#settings");
    await a.click("#agents");
    await click(a, "允许群友调用");
    await a.locator("#panel").getByText("撤销本群授权").waitFor();
    await a.click("#close");
    await a.click("#contacts");
    await fill(a, "对方账号", "bravo");
    await click(a, "发送好友申请");
    await z.reload();
    await z.click("#contacts");
    await click(z, "同意");
    await z.click("#close");
    await a.reload();
    await a.locator(".room").filter({ hasText: "测试项目" }).click();
    await a.click("#invite");
    await click(a, "邀请");
    await z.reload();
    await z.click("#contacts");
    await click(z, "加入");
    await z.waitForSelector("#settings");
    await a.reload();
    await a.click("#settings");
    await a.locator(".tile").filter({ hasText: "bravo" }).click();
    await click(a, "设为管理员");
    await z.reload();
    await z.click("#agents");
    await click(z, "添加已有员工");
    await z.locator("#panel").getByRole("checkbox", { name: /编剧/ }).check();
    await click(z, "加入本群");
    await z.locator("#panel b").filter({ hasText: "编剧" }).waitFor();
    await z.click("#close");
    await z.click("#tasks");
    await fill(z, "任务内容", "准备分镜");
    await click(z, "创建任务");
    await z.getByText("准备分镜", { exact: true }).waitFor();
    await z.click("#close");
    await z.fill("#draft", "@项目助理 查看任务");
    await z.click("#send");
    await click(z, "确认并执行");
    await a
      .locator(".bot .bubble")
      .filter({ hasText: "准备分镜" })
      .first()
      .waitFor();
    await z.setViewportSize({ width: 390, height: 844 });
    await z.click("#settings");
    if (await z.getByRole("button", { name: "解散群聊", exact: true }).count()) throw Error("admin can dissolve");
    if (
      await z.evaluate(() => document.querySelector("dialog").scrollWidth > 390)
    )
      throw Error("overflow");
    await z.click("#close");
    await z.click("#agents");
    await z
      .locator(".card")
      .filter({ hasText: "编剧" })
      .getByText("移出群聊")
      .click();
    await z
      .locator("#panel b")
      .filter({ hasText: "编剧" })
      .waitFor({ state: "hidden" });
    if (await a.locator("#close").isVisible()) await a.click("#close");
    await click(a, "新建群聊");
    await fill(a, "群名称", "第二组");
    await a
      .locator("#panel")
      .getByRole("checkbox", { name: /项目助理/ })
      .check();
    await click(a, "创建群聊");
    await a.locator("#title").filter({ hasText: "第二组" }).waitFor();
    await a.click("#settings");
    await click(a, "删除聊天");
    await click(a, "确认删除聊天");
    await a.locator(".room").filter({hasText:"第二组"}).waitFor({state:"detached"});
    await a.click("#contacts");
    await click(a, "恢复聊天");
    await a.locator("#title").filter({hasText:"第二组"}).waitFor();
    await a.click("#settings");
    await click(a, "解散群聊");
    await fill(a, "输入群名确认解散", "其他群");
    if (!await a.getByRole("button", {name:"确认解散"}).isDisabled()) throw Error("name mismatch");
    await click(a, "取消");
    await a.click("#close");
    await a.click("#agents");
    await a.locator("#panel b").filter({ hasText: "项目助理" }).waitFor();
    await a.click("#close");
    await a.locator(".room").filter({ hasText: "测试项目" }).click();
    await a.locator("#title").filter({ hasText: "测试项目" }).waitFor();
    await a.click("#tasks");
    await fill(a, "任务内容", "今日任务汇总");
    await a.getByLabel("负责人").selectOption({ label: "AI · 项目助理" });
    await click(a, "创建任务");
    await click(a, "确认并执行");
    await click(a, "交付物");
    await a.locator("#panel p").filter({ hasText: "准备分镜" }).waitFor();
    await a.click("#back");
    await click(a, "验收");
    await a.locator("#panel").getByText("已完成 · AI · 项目助理").waitFor();
    await a.click("#close");
    await a.click("#workspace");
    await a.locator("#panel input[type=file]").setInputFiles({
      name: "share.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("team"),
    });
    await click(a, "上传至本群");
    await a.locator("#panel").getByText("share.txt", { exact: true }).waitFor();
    await a.click("#close");
    await z.reload();
    await z.click("#workspace");
    await click(z, "预览");
    await z
      .locator("#panel pre")
      .getByText("team", { exact: true })
      .or(z.locator("#panel pre").filter({ hasText: "team" }))
      .first()
      .waitFor();
    await z.click("#back");
    const download = z.waitForEvent("download");
    await click(z, "下载");
    if ((await download).suggestedFilename() !== "share.txt")
      throw Error("file");
    await a.fill("#draft", "draft-alpha");
    await a.click("#profile");
    await click(a, "退出登录");
    await fill(a, "账号", "bravo");
    await fill(a, "密码", "testing123456");
    await click(a, "登录");
    await a.waitForSelector("#draft");
    if (await a.inputValue("#draft")) throw Error("draft leak");
    console.log(
      "two users, invite, promote, agent, task, message, mobile, switching and logout passed",
    );
  } catch (e) {
    for (const p of pages)
      console.error((await p.locator("body").innerText()).slice(-480));
    throw e;
  } finally {
    await b.close();
  }
})();
