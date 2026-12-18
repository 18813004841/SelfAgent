import {createChatController} from "./chat-controller.js";
import {createSessionView} from "./chat-session-view.js";

// A list may contain complete sessions (streaming) or summaries with a separate read(id).
export async function mountChatSessions(root, scope, options, api) {
  let items = [], active, busy = true, revision = 0;
  const localImages = new Map();
  const view = createSessionView(root, scope, options, {
    select: id => !busy && select(id),
    create: () => change(async () => {
      const session = await api.create();
      items.unshift(session);
      await select(session.id);
    }),
    rename: name => change(async () => {
      active.title = await api.rename(active, name);
      draw();
    }),
    remove: () => change(async () => {
      const id = active.id;
      await api.remove(id);
      items = items.filter(item => item.id !== id);
      await select(items[0]?.id);
      view.forget(id);
      localImages.delete(id);
    }),
  });

  const controller = createChatController({
    scope,
    async send(draft, id) {
      const session = active;
      const notify = () => { if (active === session) draw(); };
      if (await api.send(session, draft, notify) === false) return false;
      if (draft.images?.length) {
        const queue = localImages.get(id) || [];
        queue.push(draft.images.slice());
        localImages.set(id, queue);
      }
      if (api.read && active?.id === id) {
        active.running = true;
        await watchSession(id);
      }
    },
    onBusy(id, sending) {
      revision++;
      if (active?.id === id) {
        if (sending) view.setStatus("正在发送…");
        update();
      }
    },
    onError(error, id) {
      if (active?.id === id) view.setStatus(error.message);
    },
  });
  view.bind(controller, () => active?.id);

  function update() {
    view.update({active, busy, loading: !active?.messages, running: !!active?.running, sending: controller.busy(active?.id)});
  }

  function draw() {
    view.sessions(items, active?.id);
    view.heading(active?.title || options.emptyTitle);
    const messages = decorateImages(active?.messages || [], active?.id);
    view.render(active && !messages.length && options.greeting
      ? [{role: "assistant", text: options.greeting}] : messages);
    view.setStatus(!active ? options.emptyStatus : !active.messages ? "正在加载会话…" : active.status || "");
    update();
  }

  function decorateImages(messages, id) {
    const queue = localImages.get(id);
    if (!queue?.length) return messages;
    let imageIndex = 0;
    return messages.map(message => {
      if (message.role !== "user" || imageIndex >= queue.length || !/\[图片 × \d+\]/.test(message.text || "")) return message;
      return {...message, images: queue[imageIndex++]};
    });
  }

  async function change(work) {
    if (busy) return false;
    busy = true;
    revision++;
    update();
    try {
      await work();
      return true;
    } catch (error) {
      view.setStatus(error.message);
      return false;
    } finally {
      busy = false;
      update();
    }
  }

  function watchSession(id) {
    return controller.watch("session", {
      interval: 2000,
      read: () => api.read(id),
      apply(snapshot) {
        // A rename can finish while this read is in flight. Keep the current list title.
        Object.assign(active, {messages: snapshot.messages, running: snapshot.running, status: snapshot.status});
        draw();
        return snapshot.running;
      },
      fail(error) {
        view.setStatus(error.message);
        update();
        return !!active?.running && error.retryable !== false;
      },
    });
  }

  async function select(id) {
    controller.stop("session");
    view.resetEditors();
    active = items.find(item => item.id === id);
    view.select(id);
    if (active && api.read) active.messages = undefined;
    draw();
    if (active && api.read) await watchSession(id);
  }

  update();
  try {
    items = await api.list();
    await select(items[0]?.id);
  } catch (error) {
    view.setStatus(error.message);
  } finally {
    busy = false;
    update();
  }
  if (api.refreshInterval) {
    controller.watch("list", {
      interval: api.refreshInterval, immediate: false,
      read: async () => busy || view.editing() ? null : {revision, sessions: await api.list()},
      apply(result) {
        if (!result || busy || view.editing() || result.revision !== revision) return;
        // Never replace an object receiving a stream, even if it fell out of the latest page.
        const pending = items.filter(item => controller.busy(item.id));
        const incoming = result.sessions;
        items = [
          ...pending.filter(item => !incoming.some(next => next.id === item.id)),
          ...incoming.map(item => pending.find(local => local.id === item.id) || item),
        ];
        if (!items.some(item => item.id === active?.id)) {
          const previous = active?.id;
          select(items[0]?.id);
          if (previous) view.forget(previous);
        } else {
          active = items.find(item => item.id === active.id);
          draw();
        }
      },
      fail(error) { view.setStatus(error.message); return error.retryable !== false; },
    });
  }
}
