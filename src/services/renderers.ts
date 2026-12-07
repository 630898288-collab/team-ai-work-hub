/**
 * 渲染器注册表：新增一种成果格式 = 加一行，不动表结构。
 * preview: iframe（HTML 沙箱）| embed（PDF）| external（外链跳转）| markdown | image
 */
export type RendererDef = {
  type: string;
  label: string;
  preview: 'iframe' | 'embed' | 'external' | 'markdown' | 'image' | 'download' | 'structured';
  extensions: string[];
  mime: string;
  uploadable: boolean;
  color: string;
};

export const RENDERERS: RendererDef[] = [
  {
    type: 'html',
    label: '网页',
    preview: 'iframe',
    extensions: ['.html', '.htm'],
    mime: 'text/html; charset=utf-8',
    uploadable: true,
    color: '#2563eb',
  },
  {
    type: 'pdf',
    label: 'PDF 报告',
    preview: 'embed',
    extensions: ['.pdf'],
    mime: 'application/pdf',
    uploadable: true,
    color: '#dc2626',
  },
  {
    type: 'link',
    label: '外部链接',
    preview: 'external',
    extensions: [],
    mime: '',
    uploadable: false,
    color: '#0d9488',
  },
  {
    // 干货：公众号文章 / 网页资讯等值得收藏的外部内容。存储形态与 link 相同
    // （external_url + embed_url/embed_mode），详情页复用同一套 EmbedPreview 探测与内嵌，
    // 独立成类型是为了让它在筛选、统计和 Skill 发布意图里有自己的位置。
    type: 'tip',
    label: '干货',
    preview: 'external',
    extensions: [],
    mime: '',
    uploadable: false,
    color: '#d97706',
  },
  {
    type: 'md',
    label: '文档',
    preview: 'markdown',
    extensions: ['.md', '.markdown', '.txt'],
    mime: 'text/plain; charset=utf-8',
    uploadable: true,
    color: '#7c3aed',
  },
  {
    type: 'image',
    label: '图片',
    preview: 'image',
    extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp'],
    mime: '',
    uploadable: true,
    color: '#ea580c',
  },
  {
    // Skill 共享：包内是可执行脚本，服务端只原样存储并以下载方式交付，绝不内嵌预览
    type: 'skill',
    label: 'Skill共享',
    preview: 'download',
    extensions: ['.zip'],
    mime: 'application/zip',
    uploadable: true,
    color: '#8b5cf6',
  },
  {
    // 精选对话：结构由服务端校验后写进 metadata.conversation，前端按固定 6 区块渲染。
    // 不做 iframe、不允许前台手传文件 —— 只有走 Skill 的结构化提交才能保证模板一致。
    type: 'chat',
    label: '精选对话',
    preview: 'structured',
    extensions: ['.chat.json'],
    mime: 'application/json; charset=utf-8',
    uploadable: false,
    color: '#0f766e',
  },
];

export function renderer(type: string): RendererDef {
  return RENDERERS.find((r) => r.type === type) ?? RENDERERS[0];
}
