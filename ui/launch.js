(async () => {
  try {
    await magpie.ready;
    const options = await magpie.options.get();
    const port = Number(options?.port ?? 34786);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error();
    const url = new URL(magpie.service || `http://127.0.0.1:${port}/`,location.href);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error();
    if(!url.pathname.endsWith('/'))url.pathname+='/';
    url.searchParams.set('theme', magpie.theme?.dark ? 'dark' : 'light');
    location.replace(url.href);
  } catch {
    document.getElementById('hint').textContent = '无法连接，请检查插件端口后刷新管理页。停用插件会断开 3P Agent。';
  }
})();
