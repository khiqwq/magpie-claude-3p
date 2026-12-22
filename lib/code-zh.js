// Voluntary, reversible localization for the Windows 19.9903.1 3P frontend.
// No network/clipboard hooks or account edits. Only public labels from the paired JSON.
export async function codeChinese(pack) {
  const slot = Symbol.for('magpie.code.public-labels.1');
  if (location.protocol !== 'app:' || location.host !== 'localhost' || window !== window.top)
    throw Error('只可用于 Claude Desktop 本机 3P 主窗口。');
  if (globalThis[slot]) return globalThis[slot].restore();
  if (!document.querySelector('script[type="module"][src="/assets/v1/index-z5XHsaqJ.js"]') ||
      !document.querySelector('meta[name="i18n-catalogs"][data-i18n-messages="53085"]'))
    throw Error('不是匹配的 19.9903.1 界面。未做改动。');
  if (!pack || pack.jqhhMImrPt !== '设置' || Object.keys(pack).some(k => !/^[a-zA-Z0-9+/]{6}(?:[a-zA-Z0-9+/]{4})?$/.test(k)
      || typeof pack[k] !== 'string' || pack[k].length > 3000 || /[<>\u0000]/.test(pack[k]))) throw Error('语言数据格式不正确。');
  const { Kg: store } = await import('app://localhost/assets/v1/shared-1-BGr9x_so.js');
  if (globalThis[slot]) return '当前窗口已加载中文。';
  if (typeof store?.getState !== 'function' || typeof store?.setState !== 'function' || typeof store?.subscribe !== 'function')
    throw Error('界面语言模块不匹配。');
  const english = s => [s.localeChoice,s.localeOverride,s.messagesLocale].every(v=>!v || v==='en-US');
  if (!english(store.getState())) throw Error('请先选择 English (United States)，再加载临时中文。');
  let original, translated, unsubscribe, observer, control;
  let enabled = true;
  const pickerSelector = '[data-cds="LanguagePicker"]';
  function mountSwitch() {
    const picker = document.querySelector(pickerSelector);
    if (!picker || !picker.querySelector('[data-testid="language-picker-results"]') ||
        !picker.querySelector('button[role="radio"][lang="en-US"]') || control?.parentNode === picker) return;
    control?.remove();
    const label = document.createElement('label');
    label.className = 'flex items-center gap-sm px-md py-sm text-body';
    label.setAttribute('data-magpie-translation','zh-Hans');
    const input = document.createElement('input');
    input.type = 'checkbox'; input.checked = enabled;
    input.addEventListener('change', () => {
      enabled = input.checked;
      const current = store.getState();
      if (enabled) apply(current);
      else if (current.messages === translated) store.setState({ messages: original });
    });
    label.append(input, document.createTextNode(' 简体中文 · 本地译文（当前窗口）'));
    picker.append(label); control = label;
  }
  function restore() {
    observer?.disconnect(); control?.remove();
    unsubscribe?.();
    if (store.getState().messages === translated && original) store.setState({ messages: original });
    delete globalThis[slot];
    return '已还原当前窗口的原版文字。';
  }
  function apply(state) {
    if (!english(state)) { restore(); return; }
    if (!enabled || state.messages === translated) return;
    if (!state.messages || typeof state.messages !== 'object' || Array.isArray(state.messages)) throw Error('语言数据尚未就绪。');
    original = state.messages;
    translated = { ...original, ...pack };
    store.setState({ messages: translated });
  }
  globalThis[slot] = { restore };
  try {
    apply(store.getState());
    unsubscribe = store.subscribe((s,previous)=>{
      if (s.messages === previous.messages && english(s)) return;
      try { apply(s); } catch { restore(); }
    });
    if (store.getState().messages !== translated || translated.jqhhMImrPt !== '设置') throw Error('未能确认界面语言，已撤销。');
    // Only look for the local language picker. Don't read chat text or inspect any input value.
    observer = new MutationObserver(changes => {
      if (control?.isConnected) return;
      for (const change of changes) for (const added of change.addedNodes) {
        if (added.nodeType === 1 && (added.closest(pickerSelector) || added.querySelector(pickerSelector))) {
          mountSwitch(); return;
        }
      }
    });
    observer.observe(document.body,{childList:true,subtree:true});
    mountSwitch();
  } catch (err) { restore(); throw err; }
  return '已加载当前窗口的简体中文译文。再次运行同一片段或重新加载窗口可还原。';
}
