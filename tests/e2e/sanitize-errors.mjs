// Playwright 的 NO_COPY_PROMPT 只关闭页面快照；普通断言仍可能生成含源码/填充值的 error-context。
// 在其内置报告收尾之前移除原始错误文本，保留失败数量和安全位置；不更改测试状态或重试策略。
export function sanitizeErrors(info) {
  for (const error of info.errors) {
    // Only fixed labels may survive sanitization, never the raw process output.
    const fixture = /^(?:Error: )?Fixture (startup|shutdown failed): Browser fixture failed: (initialization deadline|initialization failure|initialization output limit|backend readiness deadline|proxy startup failure|proxy readiness deadline|child shutdown deadline|child log limit or drain failure|proxy log limit|secret found in fixture logs|process exit failure|fixture command failed: (?:anof|openssl|nginx)|fixture interrupted|TimeoutExpired|OSError|FileNotFoundError)\s*$/u.exec(error.message ?? '');
    if (fixture) info.annotations.push({ type: 'safe-failure', description: 'Fixture ' + fixture[1] + ': ' + fixture[2] });
    const interaction = ['intercepts pointer events','element is not stable','element is not visible',
      'element is not enabled','element was detached','outside of the viewport','locator resolved to 0 elements',
      'element(s) not found','Test timeout of'].find(label=>error.message?.includes(label));
    if(interaction) info.annotations.push({type:'safe-failure',description:'Action diagnostic: '+interaction});
    const location = error.stack?.split('\n').find(line => /^\s*at .*tests\/e2e\/[^\n]+:\d+:\d+\)?$/u.test(line));
    const category = /timeout/iu.test(error.message ?? '') ? 'timeout' : /Fixture/iu.test(error.message ?? '') ? 'fixture failure' : 'assertion or operation failure';
    info.annotations.push({ type: 'safe-failure', description: category + (location ? `; ${location.trim()}` : '') });
    for (const key of Object.keys(error)) delete error[key];
    if (location) error.stack = location.trim();
  }
}
