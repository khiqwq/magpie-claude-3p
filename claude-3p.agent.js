import {localIcons} from './ui/local-icons.js';

// Magpie loads this module in its Agent sandbox, separate from the page service.
// No key, authentication data, session paths or changes to the built-in agent.
export const agent = {
  id: 'claude-desktop-3p',
  name: '3P Claude Desktop',
  // The source-only fallback is a hand-drawn 3P monogram, not a vendor asset.
  icon: localIcons.edition || 'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20viewBox=%220%200%2040%2040%22%3E%3Crect%20x=%221%22%20y=%221%22%20width=%2238%22%20height=%2238%22%20rx=%2210%22%20fill=%22white%22%20stroke=%22%23ddd%22/%3E%3Cpath%20d=%22M8%2012h6a4%204%200%200%201%200%208h-3m3%200a4%204%200%200%201%200%208H8m15%200V12h5a5%205%200%200%201%200%2010h-5%22%20stroke=%22%23D56A46%22%20stroke-width=%223.2%22%20fill=%22none%22%20stroke-linecap=%22round%22%20stroke-linejoin=%22round%22/%3E%3C/svg%3E',
  config: '~/.config/magpie-claude-3p/connection.json',
  dir: '~/.config/magpie-claude-3p',
  format: 'json',
  description: 'Local, unofficial 3P Claude Desktop build using an existing Magpie gateway profile.',
  descriptions: {zh:'本机生成的非官方 3P Claude Desktop。沿用已有的 Magpie 网关配置，模型列表仅在 3P Claude Desktop 生效。'},
  notice: '请先在官方 Claude Desktop 的 3P 配置中接入同一个本机 Magpie 网关。首次使用请从插件构建，模型变更后重启 3P Claude Desktop。',
  settings: [{
    key: 'always-sync-sessions', type: 'toggle', path: 'alwaysSyncSessions', default: false,
    label: 'Sync local Code entries with the signed-in Claude Desktop app',
    labels: {zh:'与官方账号登录版同步本机 Code 会话', 'zh-TW':'與官方帳號登入版同步本機 Code 工作階段'},
    hint: 'The official 3P API mode and 3P Claude Desktop already share one library. This switch only links local Code entries with the signed-in app, not cloud chats. First enable it here, then confirm the pairing in Compatibility diagnostics. Turning it off keeps existing entries.',
    hints: {
      zh:'官方 3P API 模式和 3P Claude Desktop 默认共用会话，无需开启。此开关仅在官方账号登录版与 3P 库之间双向补全本机 Code 入口，不含云端聊天。首次开启后到插件「兼容诊断」确认配对；关闭后保留已有入口。',
      'zh-TW':'官方 3P API 模式與 3P Claude Desktop 預設共用工作階段。此開關僅在帳號登入版與 3P 之間雙向補齊本機 Code 入口，不含雲端聊天。首次開啟後到外掛「相容診斷」確認配對；關閉後保留既有入口。'
    }
  }, {
    key:'prefer-long-context', type:'toggle', path:'preferLongContext', default:false,
    label:'Prefer 1M context where available', labels:{zh:'支持时优先使用 1M 上下文','zh-TW':'支援時優先使用 1M 上下文'},
    hints:{zh:'只影响 3P Claude Desktop 模型列表，可能增加用量和费用。'}
  }]
};

// ListsModels: Magpie calls connect again when the selected catalogue changes.
export function connect({gateway, models}) {
  if (!gateway || !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):[0-9]{2,5}\/?$/.test(gateway.url)) {
    throw new Error('只支持本机 Magpie 回环网关。');
  }
  if (!Array.isArray(models) || !models.length || models.length > 200) {
    throw new Error('请为 3P Claude Desktop 选择 1 至 200 个模型。');
  }
  const catalog = models.map(m => {
    if (!m || typeof m.id !== 'string' || !m.id.trim() || m.id.length > 400 || /[\x00-\x1f\x7f]/.test(m.id)) throw new Error('模型 ID 无效。');
    return {id:m.id, name:typeof m.name==='string'?m.name.slice(0,180):m.id,
      long:m.context>=1000000, context:typeof m.context==='number'&&m.context>0?m.context:0,
      reasoning:Array.isArray(m.efforts)&&m.efforts.length>0,
      efforts:['low','medium','high','xhigh','max'].filter(v=>Array.isArray(m.efforts)&&m.efforts.indexOf(v)>=0)};
  });
  return {localGateway:gateway.url, catalog};
}
