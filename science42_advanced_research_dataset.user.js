/**
 * Science42 AdvancedResearch 批量问答采集器（浏览器控制台脚本）
 *
 * 用法：打开 https://science42.tech/#/chat 并完成登录；在浏览器开发者工具 Console
 * 粘贴本文件全文并回车，然后运行：Science42Dataset.run()
 *
 * 运行过程中的结果会保存在当前浏览器 localStorage 中。中断/刷新后再次粘贴脚本，
 * 调用 Science42Dataset.resume() 即可续跑；调用 Science42Dataset.exportJsonl()
 * 下载 OpenAI Chat Completions 微调兼容的 JSONL 文件。
 */
(() => {
  'use strict';

  const STORE_KEY = 'science42.advanced-research.dataset.v1';
  const CONFIG = {
    // AdvancedResearch 的回答可能较长；超过该时间会把本题记录为 timeout，可用 resume() 重试。
    answerTimeoutMs: 15 * 60 * 1000,
    pollMs: 1500,
    stableForMs: 7000,
    retryCount: 2,
    // true 可避免上下文串题，但会创建 150 个对话；当前平台对话配额有限，默认关闭。
    newChatForEachQuestion: false,
  };

  const TOPICS = [
    ['前沿科学', 'Hodge（霍奇）猜想', '数学与代数几何'],
    ['前沿科学', '磁约束核聚变燃烧等离子体', '等离子体物理与多物理场'],
    ['前沿科学', '人与自然互馈的地域分异机制及系统演变规律', '复杂系统、时空数据与因果分析'],
    ['前沿科学', '城市绿色空间与人类健康相互作用机理研究', '空间统计、流行病学与因果推断'],
    ['前沿科学', '具身自主智能的度量与演化', '机器人、智能体与实验设计'],
    ['前沿科学', '类生物计算范式的第一性原理与介观尺度实现机制', '神经科学、计算与动力学'],
    ['前沿科学', '“AI+”构建6G通信智能体网络的机理探究', '通信、智能体与强化学习'],
    ['前沿科学', '生物组织仿生类器官芯片', '生物流体、多物理场与类器官'],
    ['前沿科学', '阿尔茨海默病与脑类淋巴及淋巴循环动力学变化相关性', '生物流体、神经医学与参数反演'],
    ['前沿科学', '电解液微环境演化机制', '电化学、界面与电池建模'],
    ['工程技术', '深海环境智能感知关键技术研究', '海洋机器人与多传感器融合'],
    ['工程技术', '极端灾害性天气星地空新型机动平台协同观测试验及应用', '气象观测、数据融合与预报'],
    ['工程技术', '高端装备中关键高分子材料的寿命预测与寿命调控', '材料老化、多物理场与寿命预测'],
    ['工程技术', '太空计算中心构建技术', '航天系统、算力与可靠性'],
    ['工程技术', '场景驱动的全感官互联', '多模态交互与用户体验'],
    ['工程技术', '超千米深井煤矿安全高效开采关键技术', '岩土工程、安全监测与预警'],
    ['工程技术', '大模型驱动的太空具身智能机器人自主探测作业技术', '航天机器人与自主系统'],
    ['工程技术', 'AI驱动实现营养功能因子精准设计及功能食品智能制造', '食品科学、优化与安全验证'],
    ['工程技术', '全脑精细结构驱动的高仿真智能', '脑科学与多尺度仿真'],
    ['工程技术', '全息数字仿真动态人体模型构建', '数字人体、生物力学与医学影像'],
    ['产业技术', '复杂国际环境下新一代光谱快速智能找矿勘查装备产业化关键技术', '高光谱、找矿与边缘部署'],
    ['产业技术', '巨型星座商业卫星高效低成本智能制造技术', '卫星制造、数字孪生与质量管理'],
    ['产业技术', '新型电力系统下异构分散化灵活性资源的智能调控', '电力系统与多智能体调度'],
    ['产业技术', 'AI时代数字系统网络韧性设计范式变革', 'AI 安全、网络韧性与压力测试'],
    ['产业技术', '深远海大容量风电轻量化直流输电产业化', '海上风电、直流输电与可靠性'],
    ['产业技术', '面向低空经济的航空电推进系统产业化与适航体系构建', 'eVTOL、电推进与适航'],
    ['产业技术', '气候韧性农业关键技术体系', '农业、气候情景与优化'],
    ['产业技术', '合成生物学驱动的微生物农药全链条产业升级', '合成生物学、发酵与环境安全'],
    ['产业技术', '具有多靶向系统性调节和干预功能的药物研发', '网络药理学、分子建模与临床边界'],
    ['产业技术', '基于植物代谢协同机制研究提升中药材品质', '植物代谢组、品质预测与实验验证'],
  ];

  function makeQuestions([category, topic, domain], topicIndex) {
    const common = `研究主题为“${topic}”，所属方向为${domain}。`;
    return [
      `${common}请界定其核心科学/工程问题、关键概念和研究边界；梳理目前可验证的共识、主要争议与尚未解决的问题。请区分理论假设、观测事实和工程目标，并列出可检验的研究假设。`,
      `${common}请建立一个由简到繁的定量研究模型：明确输入、状态、输出和关键耦合关系；给出适用的控制方程、目标函数或约束条件，并说明参数含义、边界/初始条件、无量纲化或尺度分析思路。`,
      `${common}请设计可执行的数据与实验方案：列出数据来源、采样单位、标注或测量流程、质量控制、训练/验证/测试划分和评价指标。说明如何处理缺失、偏差、空间或时间相关性，并给出可复现的验证流程。`,
      `${common}请比较物理/机理模型、统计模型和机器学习方法在该问题中的角色；提出一个可落地的混合建模或 AI 辅助研究流程，说明模型结构、损失函数、约束、消融实验和不确定性量化，避免把预测等同于因果或证明。`,
      `${common}请提出从原型到应用的路线图：识别最关键的技术瓶颈、风险与安全/伦理/监管边界，设计压力测试和失败模式分析，并给出阶段性里程碑、验收指标及需要由真实实验、现场试验或临床试验验证的结论。`,
    ].map((prompt, index) => ({
      id: `${category}-${String(topicIndex + 1).padStart(2, '0')}-${index + 1}`,
      category, topic, domain, variant: index + 1, prompt,
    }));
  }

  // 避免依赖 React 的哈希类名；仅使用当前页面可见、语义稳定的特征。
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = el => !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const input = () => document.querySelector('textarea[placeholder*="输入关键字提问"]');
  const sendButton = () => document.querySelector('button[class*="chat-input-send"]');
  const assistantMessages = () => [...document.querySelectorAll('[data-role="assistant"] .markdown-body')]
    .filter(visible).map(el => el.innerText.trim()).filter(Boolean);
  const selectedAdvanced = () => [...document.querySelectorAll('[class*="chat-action"]')]
    .find(el => el.textContent.trim() === 'AdvancedResearch' && el.className.includes('selected'));

  function state() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || null; } catch { return null; }
  }
  function save(next) { localStorage.setItem(STORE_KEY, JSON.stringify(next)); return next; }
  function initialState() {
    const jobs = TOPICS.flatMap(makeQuestions);
    return { version: 1, createdAt: new Date().toISOString(), jobs, results: {}, running: false };
  }
  function getOrCreateState() { return state() || save(initialState()); }

  async function ensureAdvancedResearch() {
    if (selectedAdvanced()) return;
    const candidate = [...document.querySelectorAll('[class*="chat-action"]')]
      .find(el => el.textContent.trim() === 'AdvancedResearch');
    if (!candidate) throw new Error('找不到 AdvancedResearch。请确认已进入 Science42 聊天页。');
    candidate.click();
    await sleep(400);
    if (!selectedAdvanced()) throw new Error('AdvancedResearch 未切换成功。');
  }

  async function startNewChat() {
    const button = [...document.querySelectorAll('button')]
      .find(el => el.textContent.trim() === '新建聊天');
    if (!button) throw new Error('找不到“新建聊天”按钮。');
    button.click();
    for (let i = 0; i < 20 && !input(); i++) await sleep(250);
    if (!input()) throw new Error('新对话未就绪。');
  }

  function setInput(text) {
    const el = input();
    if (!el) throw new Error('找不到输入框。');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function ask(prompt) {
    if (CONFIG.newChatForEachQuestion) await startNewChat();
    await ensureAdvancedResearch();
    const before = assistantMessages().length;
    setInput(prompt);
    const button = sendButton();
    if (!button || button.disabled) throw new Error('发送按钮不可用。');
    button.click();

    const started = Date.now();
    let previous = '';
    let unchangedSince = Date.now();
    while (Date.now() - started < CONFIG.answerTimeoutMs) {
      await sleep(CONFIG.pollMs);
      const messages = assistantMessages();
      if (messages.length <= before) continue;
      const latest = messages.at(-1);
      if (!latest) continue;
      if (latest !== previous) { previous = latest; unchangedSince = Date.now(); continue; }
      if (latest.length > 40 && Date.now() - unchangedSince >= CONFIG.stableForMs) return latest;
    }
    throw new Error(`回答等待超时（${CONFIG.answerTimeoutMs / 60000} 分钟）。`);
  }

  async function run() {
    const data = getOrCreateState();
    if (data.running) throw new Error('已有采集任务正在运行。若任务实际已停止，请先执行 Science42Dataset.stop()。');
    data.running = true; save(data);
    try {
      for (const job of data.jobs) {
        if (!state()?.running) { console.info('任务已停止。'); break; }
        if (data.results[job.id]?.status === 'ok') continue;
        let lastError = null;
        for (let attempt = 1; attempt <= CONFIG.retryCount + 1; attempt++) {
          if (!state()?.running) break;
          try {
            console.info(`[${job.id}] ${job.topic}（第 ${job.variant}/5 问，尝试 ${attempt}）`);
            const answer = await ask(job.prompt);
            data.results[job.id] = { status: 'ok', collectedAt: new Date().toISOString(), job, answer };
            save(data); lastError = null; break;
          } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
            console.warn(`[${job.id}] 失败：${lastError}`);
            await sleep(3000);
          }
        }
        if (lastError) { data.results[job.id] = { status: 'error', collectedAt: new Date().toISOString(), job, error: lastError }; save(data); }
      }
    } finally { data.running = false; save(data); }
    console.info('采集结束。运行 Science42Dataset.status() 查看统计，运行 Science42Dataset.exportJsonl() 下载数据集。');
  }

  function exportJsonl() {
    const data = getOrCreateState();
    const rows = Object.values(data.results).filter(x => x.status === 'ok').map(x => JSON.stringify({
      messages: [{ role: 'user', content: x.job.prompt }, { role: 'assistant', content: x.answer }],
      metadata: { id: x.job.id, category: x.job.category, topic: x.job.topic, domain: x.job.domain, variant: x.job.variant, collected_at: x.collectedAt, source: 'science42/AdvancedResearch' },
    }));
    const blob = new Blob([rows.join('\n') + (rows.length ? '\n' : '')], { type: 'application/jsonl;charset=utf-8' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `science42_advanced_research_${new Date().toISOString().slice(0, 10)}.jsonl` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    console.info(`已导出 ${rows.length}/150 条成功问答。`);
  }

  function exportErrors() {
    const data = getOrCreateState();
    const rows = Object.values(data.results).filter(x => x.status === 'error').map(x => JSON.stringify(x));
    const blob = new Blob([rows.join('\n') + (rows.length ? '\n' : '')], { type: 'application/jsonl;charset=utf-8' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'science42_advanced_research_errors.jsonl' });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  window.Science42Dataset = {
    run, resume: run, exportJsonl, exportErrors,
    status: () => { const d = getOrCreateState(); const values = Object.values(d.results); const ok = values.filter(x => x.status === 'ok').length; const error = values.filter(x => x.status === 'error').length; return { total: d.jobs.length, ok, error, pending: d.jobs.length - ok - error, running: d.running }; },
    stop: () => { const d = getOrCreateState(); d.running = false; save(d); console.info('已标记停止；当前正在等待的单题会在本轮结束后停止。'); },
    reset: () => { if (confirm('将清空浏览器中已保存的全部采集进度。确定吗？')) { localStorage.removeItem(STORE_KEY); console.info('进度已清空。'); } },
    config: CONFIG,
  };
  console.info('Science42Dataset 已加载。共 150 个问题。运行 Science42Dataset.run() 开始；运行 Science42Dataset.status() 查看进度。');
})();
