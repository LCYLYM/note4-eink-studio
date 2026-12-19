import {lineageHtml} from './lineage.js?v=2';
import {shareReference} from './share-reference.js?v=2';

const el = (tag, text) => Object.assign(document.createElement(tag), text ? {textContent: text} : {});
const click = (title, action) => {
  const button = el('button', title);
  button.type = 'button';
  button.onclick = action;
  return button;
};

async function request(action, body) {
  let response;
  try {
    response = await fetch('/api/note-next/shares/' + action, {
      method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
    });
  } catch { throw Error('连接失败，请重试'); }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(Error(({IMPORT_STALE: '预览已变化，请重新预览', IMPORT_EXPIRED: '预览已过期，请重新预览'})[data.code] ||
      ({401: '请先登录创作台', 403: '此站点未开启分享或没有权限', 404: '未找到分享', 410: '分享已过期或撤销'})[response.status] || '操作失败，请重试'),
    {status: response.status, code: data.code});
  }
  return response.json();
}

function modal(title, draw) {
  const dialog = el('dialog');
  const opener = document.activeElement;
  const heading = el('h2', title), status = el('p');
  heading.id = 'shareHeading-' + crypto.randomUUID();
  status.setAttribute('role', 'status');
  dialog.className = 'share-modal';
  dialog.setAttribute('aria-labelledby', heading.id);
  const close = click('关闭', () => dialog.close());
  close.className = 'share-close';
  dialog.append(heading, close);
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (opener?.isConnected) opener.focus({preventScroll: true});
  }, {once: true});
  document.body.append(dialog);
  const say = text => { status.textContent = text; };
  draw(dialog, say);
  dialog.append(status);
  dialog.showModal();
  return dialog;
}

function qrFrame(source, width, height, decodeQr) {
  const canvas = el('canvas');
  const scale = Math.min(1, 1024 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(scale * width));
  canvas.height = Math.max(1, Math.round(scale * height));
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return decodeQr(ctx.getImageData(0, 0, canvas.width, canvas.height));
}

export function importDialog(initial, onImport, submit = false, options = {}) {
  return modal('导入作品', (dialog, say) => {
    const form = el('form'), field = el('input'), go = el('button', '预览');
    const preview = el('section');
    preview.className = 'share-import-preview';
    preview.setAttribute('aria-label', '导入预览');
    let generation = 0, busy = false, stopCamera = () => {};
    const current = run => dialog.open && generation === run && (options.isCurrent?.() ?? true);
    const invalidate = () => { generation++; preview.replaceChildren(); if (!busy) go.disabled = false; say(''); };
    field.addEventListener('input', invalidate);
    dialog.addEventListener('close', invalidate, {once: true});
    field.placeholder = '粘贴链接或分享码';
    field.setAttribute('aria-label', field.placeholder);
    field.autocomplete = 'off';
    field.spellcheck = false;
    field.maxLength = 512;
    field.autofocus = true;
    field.value = initial?.link ?? initial?.code ?? '';
    go.className = 'primary';
    form.append(field, go);
    form.onsubmit = async event => {
      event.preventDefault();
      event.stopPropagation();
      const ref = shareReference(field.value, location.origin);
      if (!ref) { say('需要本站的分享链接或分享码'); return; }
      if (busy || go.disabled) return;
      stopCamera();
      const run = ++generation;
      preview.replaceChildren();
      go.disabled = true;
      say('正在生成预览…');
      try {
        const data = await request('preview', ref);
        if (!current(run)) return;
        drawImportPreview(preview, data, async () => {
          if (!current(run) || busy) return;
          if (options.beforeImport && !await options.beforeImport()) return;
          if (!current(run) || busy) return;
          busy = true;
          field.disabled = go.disabled = true;
          try {
            const imported = await request('import', ref);
            if (!current(run)) return;
            await onImport(imported);
            if (current(run)) dialog.close();
          } finally {
            busy = false;
            field.disabled = go.disabled = false;
          }
        }, say);
        say('');
      } catch (error) { if (current(run)) say(error.message); }
      finally { if (current(run)) go.disabled = false; }
    };
    const fill = value => {
      const ref = shareReference(value, location.origin);
      if (!ref || busy || !dialog.open) return false;
      invalidate();
      field.value = ref.link ?? ref.code;
      say('');
      field.focus();
      return true;
    };
    async function scan(file) {
      if (!file || go.disabled) return;
      if (file.size > 8 * 1024 * 1024) { say('请选择小于 8 MB 的二维码图片'); return; }
      const run = ++generation;
      preview.replaceChildren();
      say('正在读取二维码…');
      try {
        const {decodeQr} = await import('./wish-qr.js');
        const image = await createImageBitmap(file);
        try {
          if (!current(run)) return;
          if (!fill(qrFrame(image, image.width, image.height, decodeQr))) throw Error();
        } finally { image.close(); }
      } catch { if (current(run)) say('这不是可导入的二维码'); }
    }
    const file = el('input');
    file.type = 'file';
    file.accept = 'image/*';
    file.hidden = true;
    file.onchange = () => { scan(file.files[0]); file.value = ''; };
    dialog.addEventListener('paste', event => {
      const image = [...(event.clipboardData?.files ?? [])].find(file => file.type.startsWith('image/'));
      if (image) { event.preventDefault(); scan(image); }
    });
    const qr = el('details');
    qr.append(el('summary', '二维码'), file, click('打开图片', () => file.click()));
    if (navigator.mediaDevices?.getUserMedia) {
      const video = el('video');
      video.muted = true;
      video.playsInline = true;
      video.hidden = true;
      let stream, timer, sequence = 0;
      function stop() {
        sequence++;
        clearInterval(timer);
        stream?.getTracks().forEach(track => track.stop());
        stream = undefined;
        video.srcObject = null;
        video.hidden = true;
        camera.textContent = '扫码';
      }
      stopCamera = stop;
      const camera = click('扫码', async () => {
        if (video.srcObject || camera.textContent === '停止扫码') { stop(); return; }
        const run = ++sequence;
        camera.textContent = '停止扫码';
        try {
          const {decodeQr} = await import('./wish-qr.js');
          if (run !== sequence || !dialog.open) return;
          const opened = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: 'environment'}}});
          if (run !== sequence || !dialog.open) { opened.getTracks().forEach(track => track.stop()); return; }
          stream = opened;
          video.srcObject = stream;
          video.hidden = false;
          await video.play();
          if (run !== sequence) return;
          timer = setInterval(() => {
            if (!video.videoWidth || go.disabled) return;
            try {
              if (fill(qrFrame(video, video.videoWidth, video.videoHeight, decodeQr))) stop();
            } catch {}
          }, 350);
        } catch {
          if (run !== sequence) return;
          stop();
          say('无法打开相机，请粘贴内容或打开二维码图片');
        }
      });
      qr.append(camera, video);
      qr.ontoggle = () => { if (!qr.open) stop(); };
      dialog.addEventListener('close', stop, {once: true});
      const visibility = () => { if (document.hidden) stop(); };
      document.addEventListener('visibilitychange', visibility);
      dialog.addEventListener('close', () => document.removeEventListener('visibilitychange', visibility), {once: true});
    }
    const clipboard = click('粘贴', async () => {
      const run = generation;
      try {
        const text = await navigator.clipboard.readText();
        if (current(run) && !fill(text)) say('剪贴板中没有本站分享链接或分享码');
      } catch { if (dialog.open) { field.focus(); say('请粘贴链接，或打开二维码图片'); } }
    });
    clipboard.setAttribute('aria-label', '粘贴分享链接或分享码');
    clipboard.disabled = !navigator.clipboard?.readText;
    dialog.append(form, clipboard, qr, preview);
    if (submit) queueMicrotask(() => form.requestSubmit());
  });
}

function drawImportPreview(mount, data, confirm, say) {
  const image = el('img');
  image.width = 400;
  image.height = 300;
  image.alt = '墨水屏作品预览';
  image.className = 'share-preview';
  if (typeof data.image !== 'string' || !data.image.startsWith('data:image/')) throw Error('预览暂不可用');
  image.src = data.image;
  const open = click('导入独立副本', async () => {
    if (open.disabled) return;
    open.disabled = true;
    try { await confirm(); }
    catch (error) { if (mount.isConnected) say(error.message); }
    finally { open.disabled = false; }
  });
  open.className = 'primary';
  mount.append(image);
  mount.insertAdjacentHTML('beforeend', lineageHtml(data));
  mount.append(el('p', '独立保存，不替换当前作品或私有存档。'), open);
}

export function sharePreview(ref, onImport, options) {
  return importDialog(ref, onImport, true, options);
}

export function shareDialog(definition, parentDigest, ancestors, remixReceipt) {
  modal('分享作品', (dialog, say) => {
    const create = click('创建分享链接', async () => {
      create.disabled = true;
      try {
        const share = await request('create', {kind: 'declarative', definition,
          ...(typeof remixReceipt === 'string' ? {remix_receipt: remixReceipt} : {parentDigest, ancestors})});
        if (!dialog.open) return;
        const field = el('input');
        field.value = share.studioLink;
        field.readOnly = true;
        field.setAttribute('aria-label', '分享链接');
        field.onclick = () => field.select();
        const code = el('code', share.code);
        const copy = click('复制链接', async () => {
          try { await navigator.clipboard.writeText(field.value); say('已复制链接'); }
          catch { field.focus(); field.select(); say('请手动复制选中的链接'); }
        });
        copy.className = 'primary';
        const details = el('details');
        details.append(el('summary', '二维码'));
        details.ontoggle = async () => {
          if (!details.open || details.querySelector('img')) return;
          try {
            const {encodeQr} = await import('./wish-qr.js');
            const image = el('img');
            image.alt = '作品分享二维码';
            image.src = 'data:image/svg+xml,' + encodeURIComponent(encodeQr(share.studioLink, 'svg', {border: 4, scale: 4}));
            details.append(image);
          } catch { say('无法显示二维码，请复制链接'); }
        };
        const expiry = el('time', '有效期至 ' + new Date(share.expiresAt).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}));
        create.replaceWith(copy, field, code, expiry, details);
        copy.focus();
      } catch (error) { say(error.message); }
      finally { create.disabled = false; }
    });
    create.className = 'primary';
    dialog.append(create);
  });
}
