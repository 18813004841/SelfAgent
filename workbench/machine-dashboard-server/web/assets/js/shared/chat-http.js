// A network deadline only ends this browser request. Execution limits belong to the service.
async function request(scope, url, body, {timeout = 30000, headers = {}, onWait}, consume) {
  const controller = new AbortController();
  let timer;
  const clear = () => clearTimeout(timer);
  scope.signal.addEventListener("abort", clear, {once: true});
  function reset() {
    clearTimeout(timer);
    if (timeout) timer = setTimeout(() => controller.abort(), timeout);
  }
  reset();
  try {
    onWait?.(reset);
    const options = body === undefined ? {cache: "no-store"} : {
      method: "POST", headers: {"Content-Type": "application/json", ...headers}, body: JSON.stringify(body),
    };
    const response = await scope.fetch(url, {...options, signal: controller.signal});
    if (consume && response.ok) return await consume(response, reset);
    const data = await response.json().catch(() => null);
    if (controller.signal.aborted) throw Error();
    if (!response.ok || !data?.ok) {
      const error = Error(data?.error || "请求失败（HTTP " + response.status + "）");
      error.retryable = response.status >= 500 || [408, 429].includes(response.status);
      throw error;
    }
    return data;
  } catch (error) {
    if (controller.signal.aborted) throw Error("等待响应超时，请核对执行状态后再操作。");
    throw error;
  } finally {
    scope.signal.removeEventListener("abort", clear);
    clearTimeout(timer);
  }
}

export function chatJson(scope, url, body, options = {}) {
  return request(scope, url, body, options);
}

// Split only after decoding, including a possible final line without a newline.
export function chatStream(scope, url, body, receive, timeout = 195000) {
  return request(scope, url, body, {timeout}, async (response, reset) => {
    if (!response.body) throw Error("浏览器不支持读取流式响应");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const {value, done} = await reader.read();
        reset();
        buffer += decoder.decode(value, {stream: !done});
        const lines = buffer.split("\n");
        buffer = done ? "" : lines.pop();
        for (const line of lines) {
          if (line.trim() && await receive(JSON.parse(line)) === false) return;
        }
        if (done) throw Error("连接中断，未收到执行完成通知");
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  });
}
