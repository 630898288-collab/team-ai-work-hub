/**
 * 精选对话（type='chat'）的结构化模板。
 *
 * 设计约束：
 * - 不新增数据库列，数据存进 assets.metadata.conversation（已有 JSON 列）。
 * - 服务端是「结构一致性」的唯一把关人：所有提交都经 normalizeConversation()
 *   清洗并重写成同一形状，缺必填字段直接拒收。前端因此可以零容错渲染。
 * - 可空字段一律补齐为空串 / 空数组，前端按「空则不显示区块」处理，
 *   既保证每个人看到的区块顺序一致，又不逼发布者写一堆废话。
 */

export type NodeKind = 'start' | 'question' | 'overturn' | 'decision';

export type ConversationNode = {
  /** 阶段名，如「起点假设」「人的质疑」「推翻与重构」「决策」 */
  stage: string;
  /** 触发这个问题的是什么 */
  trigger: string;
  /** 人补充、质疑或纠正了什么 —— 火花的起点 */
  humanPush: string;
  /** AI 当时的回应 */
  aiResponse: string;
  /** 这一轮之后思考转向了哪里 */
  turn: string;
  kind: NodeKind;
};

export type ConversationIteration = { from: string; to: string; reason: string };
export type ConversationExcerpt = { role: 'human' | 'ai'; text: string };

export type Conversation = {
  schema: 1;
  /** 一句话结论：3 秒判断值不值得读 */
  headline: string;
  meta: {
    author: string;
    date: string;
    model: string;
    domain: string;
    turns: number;
  };
  why: {
    background: string;
    question: string;
    initialAssumption: string;
  };
  sparks: {
    nodes: ConversationNode[];
    disagreements: string[];
    overturned: string[];
    insights: string[];
    iterations: ConversationIteration[];
  };
  outcome: {
    strategy: string;
    conclusions: string[];
    decisions: string[];
    openQuestions: string[];
  };
  takeaways: {
    quotes: string[];
    frameworks: string[];
    prompts: string[];
  };
  /** 可选：脱敏后的原话摘录。默认不传全文，由发布者人工勾选 */
  excerpts: ConversationExcerpt[];
};

export type ParseResult = { ok: true; data: Conversation } | { ok: false; errors: string[] };

const MAX_TEXT = 2000;
const MAX_LIST = 20;
const MAX_NODES = 12;
const KINDS: NodeKind[] = ['start', 'question', 'overturn', 'decision'];

function text(v: unknown): string {
  if (v == null) return '';
  return String(v).trim().slice(0, MAX_TEXT);
}

function list(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(text).filter(Boolean).slice(0, MAX_LIST);
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function nodeList(v: unknown): ConversationNode[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, MAX_NODES).map((raw, i, arr) => {
    const n = obj(raw);
    const rawKind = text(n.kind);
    const kind: NodeKind = KINDS.includes(rawKind as NodeKind)
      ? (rawKind as NodeKind)
      : i === 0
        ? 'start'
        : i === arr.length - 1
          ? 'decision'
          : 'question';
    return {
      stage: text(n.stage) || `阶段 ${i + 1}`,
      trigger: text(n.trigger),
      humanPush: text(n.humanPush ?? n.human_push ?? n.human),
      aiResponse: text(n.aiResponse ?? n.ai_response ?? n.ai),
      turn: text(n.turn),
      kind,
    };
  });
}

/**
 * 校验并规范化一份精选对话。
 * 返回的数据一定是完整形状：前端不需要再判断字段是否存在。
 */
export function normalizeConversation(raw: unknown): ParseResult {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, errors: ['conversation 不是合法 JSON'] };
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, errors: ['conversation 必须是 JSON 对象'] };
  }
  const r = obj(parsed);
  const meta = obj(r.meta);
  const why = obj(r.why);
  const sparks = obj(r.sparks);
  const outcome = obj(r.outcome);
  const takeaways = obj(r.takeaways);

  const nodes = nodeList(sparks.nodes);
  const conclusions = list(outcome.conclusions);
  const errors: string[] = [];
  if (!text(r.headline)) errors.push('headline（一句话结论）');
  if (!text(why.question)) errors.push('why.question（要解决的问题）');
  if (nodes.length < 2) errors.push('sparks.nodes（思考脉络至少 2 个节点）');
  if (!conclusions.length) errors.push('outcome.conclusions（关键结论至少 1 条）');
  if (errors.length) return { ok: false, errors };

  const turnsRaw = Number(meta.turns);
  const excerpts = (Array.isArray(r.excerpts) ? r.excerpts : []).slice(0, MAX_LIST).map((x) => {
    const e = obj(x);
    return {
      role: text(e.role) === 'ai' ? ('ai' as const) : ('human' as const),
      text: text(e.text),
    };
  }).filter((e) => e.text);

  return {
    ok: true,
    data: {
      schema: 1,
      headline: text(r.headline),
      meta: {
        author: text(meta.author),
        date: text(meta.date),
        model: text(meta.model),
        domain: text(meta.domain),
        turns: Number.isFinite(turnsRaw) && turnsRaw > 0 ? Math.min(Math.round(turnsRaw), 9999) : 0,
      },
      why: {
        background: text(why.background),
        question: text(why.question),
        initialAssumption: text(why.initialAssumption ?? why.initial_assumption),
      },
      sparks: {
        nodes,
        disagreements: list(sparks.disagreements),
        overturned: list(sparks.overturned),
        insights: list(sparks.insights),
        iterations: (Array.isArray(sparks.iterations) ? sparks.iterations : []).slice(0, MAX_LIST).map((x) => {
          const it = obj(x);
          return { from: text(it.from), to: text(it.to), reason: text(it.reason) };
        }).filter((it) => it.from || it.to || it.reason),
      },
      outcome: {
        strategy: text(outcome.strategy),
        conclusions,
        decisions: list(outcome.decisions),
        openQuestions: list(outcome.openQuestions ?? outcome.open_questions),
      },
      takeaways: {
        quotes: list(takeaways.quotes),
        frameworks: list(takeaways.frameworks),
        prompts: list(takeaways.prompts),
      },
      excerpts,
    },
  };
}

/** 从 assets.metadata 里读出 conversation 段；脏数据一律返回 null */
export function parseConversationMeta(metadata: unknown): Conversation | null {
  let m: unknown = metadata;
  if (typeof m === 'string') {
    try {
      m = JSON.parse(m);
    } catch {
      return null;
    }
  }
  const raw = obj(m).conversation;
  if (!raw) return null;
  const r = normalizeConversation(raw);
  return r.ok ? r.data : null;
}

/**
 * 把 conversation 段合并进 metadata，保留 skill、metaSource 等其它键。
 * 覆盖升级时若本次没传 conversation，旧段原样保留，不会被新文件顶掉。
 */
export function mergeConversationMeta(base: unknown, patch?: Conversation): Record<string, unknown> {
  let out: Record<string, unknown> = {};
  if (typeof base === 'string') {
    try {
      const p = JSON.parse(base);
      if (p && typeof p === 'object') out = { ...p };
    } catch {
      /* 脏数据当空对象处理 */
    }
  } else if (base && typeof base === 'object') {
    out = { ...(base as Record<string, unknown>) };
  }
  if (patch) out.conversation = patch;
  return out;
}

/** 拼成可检索纯文本，写进 assets.raw_text，让站内搜索能命中对话里的结论与洞见 */
export function conversationSearchText(c: Conversation): string {
  const parts: string[] = [
    c.headline,
    c.meta.domain,
    c.why.background,
    c.why.question,
    c.why.initialAssumption,
    ...c.sparks.nodes.flatMap((n) => [n.stage, n.trigger, n.humanPush, n.aiResponse, n.turn]),
    ...c.sparks.disagreements,
    ...c.sparks.overturned,
    ...c.sparks.insights,
    ...c.sparks.iterations.flatMap((i) => [i.from, i.to, i.reason]),
    c.outcome.strategy,
    ...c.outcome.conclusions,
    ...c.outcome.decisions,
    ...c.outcome.openQuestions,
    ...c.takeaways.quotes,
    ...c.takeaways.frameworks,
    ...c.takeaways.prompts,
    ...c.excerpts.map((e) => e.text),
  ];
  return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 20000);
}
