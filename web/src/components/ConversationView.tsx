import { useState, type ReactNode } from 'react';
import type { Conversation, ConversationNode } from '../api';
import { useLang, useT } from '../i18n';

/**
 * 精选对话的标准版式：6 个区块的顺序与标题对所有人固定。
 * 区块永远渲染（空内容给一行「未记录」），字段为空时才省略，
 * 这样「结构一致」和「不写废话」两件事同时成立。
 */
type Props = {
  data: Conversation | null;
  title: string;
  author: string;
  updatedAt: string;
};

const BLOCKS = [
  ['01', '为什么聊'],
  ['02', '思维链导图'],
  ['03', '碰撞火花'],
  ['04', '聊出了什么'],
  ['05', '可带走'],
  ['06', '原始摘录'],
] as const;

const KIND_COLOR: Record<ConversationNode['kind'], string> = {
  start: '#185fa5',
  question: '#ba7517',
  overturn: '#ba7517',
  decision: '#185fa5',
};

/** 节点类型的中文原文 key，由 T() 翻译 */
const KIND_LABEL: Record<ConversationNode['kind'], string> = {
  start: '起点',
  question: '质疑',
  overturn: '重构',
  decision: '决策',
};

function cut(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function Field({ label, value, accent }: { label: string; value: string; accent?: string }) {
  const T = useT();
  const empty = !value.trim();
  return (
    <div className="cv-field" style={accent ? { borderLeftColor: accent } : undefined}>
      <span className="cv-field-label">{label}</span>
      <span className={`cv-field-value${empty ? ' cv-is-empty' : ''}`}>{empty ? T('本次对话未记录') : value}</span>
    </div>
  );
}

function Items({ label, items, accent }: { label: string; items: string[]; accent?: string }) {
  const T = useT();
  return (
    <div className="cv-group">
      <div className="cv-group-label">{label}</div>
      {items.length ? (
        <ul className="cv-list">
          {items.map((s, i) => (
            <li key={i} style={accent ? { borderLeftColor: accent } : undefined}>{s}</li>
          ))}
        </ul>
      ) : (
        <div className="cv-empty-field">{T('本次对话未记录')}</div>
      )}
    </div>
  );
}

function Block({
  no, title, hint, children,
}: { no: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="cv-block" id={`cv-${no}`}>
      <div className="cv-block-head">
        <span className="cv-no">{no}</span>
        <h3>{title}</h3>
        {hint && <span className="cv-hint">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

/** 思维链：节点按每行 3 个折行，跨行用折线连接；点击节点看这一轮的完整碰撞明细 */
function MindChain({ nodes }: { nodes: ConversationNode[] }) {
  const T = useT();
  const [selected, setSelected] = useState(0);
  const W = 190;
  const H = 76;
  const GAP_X = 35;
  const GAP_Y = 46;
  const X0 = 20;
  const Y0 = 18;
  const PER_ROW = 3;

  const x = (i: number) => X0 + (i % PER_ROW) * (W + GAP_X);
  const y = (i: number) => Y0 + Math.floor(i / PER_ROW) * (H + GAP_Y);
  const rows = Math.max(1, Math.ceil(nodes.length / PER_ROW));
  const height = Y0 + (rows - 1) * (H + GAP_Y) + H + 18;

  const active = nodes[Math.min(selected, nodes.length - 1)];

  return (
    <div className="cv-chain">
      <svg viewBox={`0 0 680 ${height}`} width="100%" role="img" aria-label={T('本次对话的思考脉络，点击节点查看每一轮人与 AI 的碰撞')}>
        <defs>
          <marker id="cv-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke" strokeWidth="1.5" strokeLinecap="round" />
          </marker>
        </defs>
        {nodes.slice(0, -1).map((n, i) => {
          const sameRow = Math.floor(i / PER_ROW) === Math.floor((i + 1) / PER_ROW);
          const cx = x(i) + W / 2;
          const cy = y(i) + H / 2;
          let d: string;
          if (sameRow) {
            d = `M${x(i) + W} ${cy} L${x(i + 1) - 4} ${cy}`;
          } else {
            const mid = y(i) + H + 18;
            d = `M${cx} ${y(i) + H} L${cx} ${mid} L${x(i + 1) + W / 2} ${mid} L${x(i + 1) + W / 2} ${y(i + 1) - 4}`;
          }
          return <path key={`e${i}`} d={d} fill="none" stroke={KIND_COLOR[n.kind]} strokeWidth="1.2" markerEnd="url(#cv-arrow)" />;
        })}
        {nodes.map((n, i) => {
          const color = KIND_COLOR[n.kind];
          const on = i === selected;
          return (
            <g key={i} className="cv-node" onClick={() => setSelected(i)} role="button" tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setSelected(i); }}>
              <rect x={x(i)} y={y(i)} width={W} height={H} rx={10}
                fill={on ? '#eef5fb' : 'var(--surface)'} stroke={color} strokeWidth={on ? 1.6 : 0.8} />
              <rect x={x(i) + 12} y={y(i) + 12} width={28} height={16} rx={4} fill={color} opacity={on ? 1 : 0.75} />
              <text x={x(i) + 26} y={y(i) + 20} textAnchor="middle" fontSize="10" fill="#fff" dominantBaseline="central">
                {T(KIND_LABEL[n.kind])}
              </text>
              <text x={x(i) + 12} y={y(i) + 43} fontSize="13" fontWeight="500" fill="var(--text)" dominantBaseline="central">
                {cut(n.stage, 12)}
              </text>
              <text x={x(i) + 12} y={y(i) + 61} fontSize="11" fill="var(--muted)" dominantBaseline="central">
                {cut(n.turn || n.trigger || '—', 15)}
              </text>
            </g>
          );
        })}
      </svg>
      {active && (
        <div className="cv-node-detail">
          <div className="cv-node-detail-head">
            <span className="cv-node-index">{T('节点 {i} / {n}', { i: selected + 1, n: nodes.length })}</span>
            <b>{active.stage}</b>
            <span className="cv-hint">{T('点导图上的其它节点可切换')}</span>
          </div>
          <Field label={T('触发问题')} value={active.trigger} />
          <Field label={T('人的质疑 / 补充')} value={active.humanPush} accent="#ba7517" />
          <Field label={T('AI 的回应')} value={active.aiResponse} />
          <Field label={T('转向结果')} value={active.turn} accent="#185fa5" />
        </div>
      )}
    </div>
  );
}

export default function ConversationView({ data, title, author, updatedAt }: Props) {
  const T = useT();
  const { lang } = useLang();
  if (!data) {
    return (
      <div className="cv-scroll">
        <div className="cv-missing">
          <h3>{T('这条精选对话的结构数据缺失')}</h3>
          <p>{T('精选对话需要由发布 Skill 按标准模板提交。请联系发布者用同一 slug 重新发布一次。')}</p>
        </div>
      </div>
    );
  }

  const c = data;
  const metaBits = [
    c.meta.author || author,
    c.meta.date || updatedAt,
    c.meta.model,
    c.meta.domain,
    c.meta.turns ? T('{n} 轮对话', { n: c.meta.turns }) : '',
  ].filter(Boolean);

  const go = (no: string) => {
    document.getElementById(`cv-${no}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="cv-scroll">
      <div className="cv-wrap">
        <div className="cv-head">
          <div className="cv-kicker">{T('精选对话 · 固定结构')}</div>
          <h2>{title}</h2>
          <div className="cv-headline">{c.headline}</div>
          {metaBits.length > 0 && <div className="cv-meta">{metaBits.join(' · ')}</div>}
        </div>

        <nav className="cv-nav" aria-label={T('区块导航')}>
          {BLOCKS.map(([no, label]) => (
            <button key={no} className="ghost-btn" onClick={() => go(no)}>{no} {T(label)}</button>
          ))}
        </nav>

        <Block no="01" title={T('为什么聊')} hint={T('交代起点，先看清当时到底想解决什么')}>
          <div className="cv-grid-3">
            <Field label={T('背景')} value={c.why.background} />
            <Field label={T('要解决的问题')} value={c.why.question} accent="#185fa5" />
            <Field label={T('起点假设')} value={c.why.initialAssumption} />
          </div>
        </Block>

        <Block no="02" title={T('思维链导图')} hint={T('由脉络节点自动生成，点击节点看每一轮的碰撞')}>
          <MindChain nodes={c.sparks.nodes} />
          {c.sparks.overturned.length > 0 && (
            <div className="cv-denied">
              <span className="cv-denied-label">{T('被否路径')}</span>
              {c.sparks.overturned.map((s, i) => <span key={i} className="cv-denied-item">{s}</span>)}
            </div>
          )}
        </Block>

        <Block no="03" title={T('碰撞火花')} hint={T('核心区：记录的不是一问一答，而是每一次认知变化')}>
          <Items label={T('关键分歧')} items={c.sparks.disagreements} accent="#ba7517" />
          <Items label={T('被推翻的假设')} items={c.sparks.overturned} accent="#ba7517" />
          <Items label={T('新洞见')} items={c.sparks.insights} accent="#0f766e" />
          <div className="cv-group">
            <div className="cv-group-label">{T('迭代轨迹')}</div>
            {c.sparks.iterations.length ? (
              <ul className="cv-list">
                {c.sparks.iterations.map((it, i) => (
                  <li key={i}>
                    <b>{it.from}</b> → <b>{it.to}</b>{it.reason ? `${lang === 'en' ? ': ' : '：'}${it.reason}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="cv-empty-field">{T('本次对话未记录')}</div>
            )}
          </div>
        </Block>

        <Block no="04" title={T('聊出了什么')} hint={T('可落地产出，以及诚实保留的未决问题')}>
          <Field label={T('最终策略 / 方案')} value={c.outcome.strategy} accent="#185fa5" />
          <div className="cv-grid-2">
            <Items label={T('关键结论')} items={c.outcome.conclusions} accent="#0f766e" />
            <Items label={T('已定决策')} items={c.outcome.decisions} accent="#185fa5" />
          </div>
          <Items label={T('未决问题')} items={c.outcome.openQuestions} accent="#ba7517" />
        </Block>

        <Block no="05" title={T('可带走')} hint={T('能直接复用的东西')}>
          <div className="cv-grid-3">
            <Items label={T('金句')} items={c.takeaways.quotes} />
            <Items label={T('可复用框架')} items={c.takeaways.frameworks} />
            <Items label={T('提示词')} items={c.takeaways.prompts} />
          </div>
        </Block>

        <Block no="06" title={T('原始摘录')} hint={T('默认只放人工勾选过的脱敏原话，不上传对话全文')}>
          {c.excerpts.length ? (
            <div className="cv-excerpts">
              {c.excerpts.map((e, i) => (
                <div key={i} className={`cv-excerpt ${e.role}`}>
                  <span className="cv-excerpt-role">{e.role === 'ai' ? 'AI' : T('人')}</span>
                  <span>{e.text}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="cv-empty-field">{T('本次对话未附原话摘录')}</div>
          )}
        </Block>
      </div>
    </div>
  );
}
