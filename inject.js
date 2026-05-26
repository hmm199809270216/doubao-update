(function() {
    'use strict';

    let imageList = [];
    let videoList = [];
    const videoCache = new Map();
    let floatPanel = null;
    let isDragging = false;
    let dragStartX = 0, dragStartY = 0;
    let panelStartX = 0, panelStartY = 0;
    let currentModal = null;
    let remainingTimer = null;
    let currentRemainingDays = null;

    function showToast(message, type = 'error') {
        const toast = document.createElement('div');
        toast.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            background: ${type === 'success' ? '#10b981' : '#ef4444'};
            color: white;
            padding: 10px 16px;
            border-radius: 8px;
            font-size: 13px;
            z-index: 100001;
            font-family: system-ui;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
            animation: fadeInOut 2.5s ease forwards;
        `;
        toast.textContent = type === 'success' ? '✓ ' + message : '⚠️ ' + message;
        document.body.appendChild(toast);
        setTimeout(() => { if (toast.parentNode) toast.remove(); }, 2500);
    }

    async function downloadImageDirect(url, filename) {
        try {
            const response = await fetch(url, { credentials: 'include' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const blob = await response.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(a.href);
            return true;
        } catch (err) {
            console.error('[下载] 图片失败', err);
            return false;
        }
    }

    async function downloadVideoDirect(vid, messageId, filename) {
        try {
            const result = await getVideoDownloadUrl(messageId, vid);
            if (!result.success) throw new Error(result.error);
            const response = await fetch(result.videoUrl, { credentials: 'include' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const blob = await response.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(a.href);
            return true;
        } catch (err) {
            console.error('[下载] 视频失败', err);
            return false;
        }
    }

    async function callGetPlayInfo(videoKey) {
        const baseUrl = 'https://www.doubao.com/samantha/media/get_play_info';
        const params = new URLSearchParams({
            aid: '497858',
            device_platform: 'web',
            samantha_web: '1',
            'use-olympus-account': '1',
            version_code: '20800',
            pkg_type: 'release_version',
            web_tab_id: crypto.randomUUID()
        });
        const url = `${baseUrl}?${params.toString()}`;
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'accept': 'application/json', 'content-type': 'application/json', 'agw-js-conv': 'str', 'origin': location.origin, 'referer': location.href },
            credentials: 'include',
            body: JSON.stringify({ key: videoKey, type: 'video' })
        });
        const json = await response.json();
        if (json.code !== 0) throw new Error(`get_play_info 错误: code=${json.code}`);
        const data = json.data;
        if (!data) throw new Error('无 data');
        const originalMedia = data.original_media_info;
        if (!originalMedia || !originalMedia.main_url) {
            const playInfos = data.play_infos || (data.play_info ? [data.play_info] : []);
            const playInfo = playInfos[0];
            if (!playInfo || !playInfo.main) throw new Error('未找到视频播放地址');
            const mainUrl = playInfo.main.replace(/lr=[^&]+/g, 'lr=video_gen_no_watermark');
            const backupUrl = playInfo.backup ? playInfo.backup.replace(/lr=[^&]+/g, 'lr=video_gen_no_watermark') : null;
            return { mainUrl, backupUrl, width: playInfo.width, height: playInfo.height };
        }
        let mainUrl = originalMedia.main_url;
        let backupUrl = originalMedia.backup_url || null;
        mainUrl = mainUrl.replace(/lr=[^&]+/g, 'lr=video_gen_no_watermark');
        if (backupUrl) backupUrl = backupUrl.replace(/lr=[^&]+/g, 'lr=video_gen_no_watermark');
        return { mainUrl, backupUrl, width: originalMedia.width, height: originalMedia.height };
    }

    async function getVideoDownloadUrl(messageId, vid) {
        try {
            const playResult = await callGetPlayInfo(vid);
            if (playResult && playResult.mainUrl) {
                return { success: true, videoUrl: playResult.mainUrl, backupUrl: playResult.backupUrl, width: playResult.width, height: playResult.height, source: 'get_play_info' };
            }
        } catch (err) { console.warn('[视频] 新接口失败', err); }
        try {
            const share = await callDoubaoShareSave(messageId);
            if (!share?.share_id) return { success: false, error: '获取分享ID失败' };
            const videoData = await callGetVideoShareInfo(share.share_id, vid);
            if (!videoData) return { success: false, error: '获取视频信息失败' };
            const extracted = extractNoWatermarkVideoUrl(videoData);
            if (!extracted) return { success: false, error: '提取链接失败' };
            return { success: true, videoUrl: extracted.mainUrl, backupUrl: extracted.backupUrl, width: extracted.width, height: extracted.height, source: 'legacy' };
        } catch (err) {
            return { success: false, error: err.message };
        }
    }

    async function callDoubaoShareSave(messageId) {
        const body = { message_id: messageId };
        try {
            const response = await fetch("https://api-normal.doubao.com/alice/media/bigmusic/share_save?version_code=20800&language=zh&device_platform=web&aid=497858&real_aid=497858&pkg_type=release_version&device_id=7550681679050343936&pc_version=3.14.6&region=CN&sys_region=CN&samantha_web=1&use-olympus-account=1", {
                method: "POST",
                headers: { "Content-Type": "application/json", "Accept": "application/json" },
                credentials: "include",
                body: JSON.stringify(body)
            });
            const data = await response.json();
            if (data.code === 0 && data.data) return { success: true, share_id: data.data.share_id };
            return { success: false };
        } catch (e) { return { success: false }; }
    }

    async function callGetVideoShareInfo(shareId, vid) {
        const url = "https://www.doubao.com/creativity/share/get_video_share_info?version_code=20800&language=zh&device_platform=web&aid=497858&real_aid=497858&pkg_type=release_version&device_id=7550681679050343936&pc_version=3.14.6&region=CN&sys_region=CN&samantha_web=1&use-olympus-account=1&web_tab_id=" + crypto.randomUUID();
        try {
            const resp = await fetch(url, {
                method: "POST",
                headers: { "accept": "application/json", "content-type": "application/json", "agw-js-conv": "str" },
                credentials: "include",
                body: JSON.stringify({ share_id: shareId, vid, creation_id: "" })
            });
            const json = await resp.json();
            if (json.code === 0 && json.data) return json.data;
            return null;
        } catch (e) { return null; }
    }

    function extractNoWatermarkVideoUrl(data) {
        const playInfo = data?.play_infos?.[0] || data?.play_info || (data?.main ? data : null);
        if (!playInfo?.main) return null;
        const replaceLr = (url) => url?.replace(/lr=video_gen_watermark_dyn/, "lr=video_gen_no_watermark").replace(/lr=video_gen_watermark/, "lr=video_gen_no_watermark");
        return { mainUrl: replaceLr(playInfo.main), backupUrl: replaceLr(playInfo.backup), width: playInfo.width, height: playInfo.height };
    }

    function extractMetadataFromCreation(cr) {
        let model = null, ratio = null, style = null;
        function deepSearch(obj, depth = 0) {
            if (depth > 6 || !obj || typeof obj !== 'object') return;
            if (obj.model && typeof obj.model === 'string') model = obj.model;
            if (obj.ratio && typeof obj.ratio === 'string') ratio = obj.ratio;
            if (obj.style && typeof obj.style === 'string') style = obj.style;
            if (model && ratio && style) return;
            const paths = ['image.meta', 'image.extra', 'parameters', 'params', 'extra', 'generation_params', 'generation_extra', 'request_params'];
            for (let p of paths) {
                const parts = p.split('.');
                let cur = obj;
                for (let part of parts) {
                    if (cur && typeof cur === 'object' && part in cur) cur = cur[part];
                    else { cur = null; break; }
                }
                if (cur && typeof cur === 'object') {
                    if (!model && cur.model) model = cur.model;
                    if (!ratio && cur.ratio) ratio = cur.ratio;
                    if (!style && cur.style) style = cur.style;
                }
            }
            for (let key in obj) {
                if (obj[key] && typeof obj[key] === 'object') {
                    deepSearch(obj[key], depth + 1);
                    if (model && ratio && style) break;
                }
            }
        }
        deepSearch(cr);
        const prompt = cr.prompt || cr.user_prompt || cr.user_input || '';
        if (!model) {
            let m = prompt.match(/(?:模型|model)[：:]\s*([^\s,，]+)/i);
            if (m) model = m[1];
            else if (prompt.includes('Seedream')) model = 'Seedream 4.5';
        }
        if (!ratio) {
            let r = prompt.match(/(?:比例|尺寸|aspect)[：:]\s*([\d:]+)/i);
            if (r) ratio = r[1];
            else {
                let sz = prompt.match(/(\d+)[*x](\d+)/i);
                if (sz) ratio = `${sz[1]}:${sz[2]}`;
            }
        }
        if (!style) {
            let s = prompt.match(/(?:风格|style)[：:]\s*([^，,。]+)/i);
            if (s) style = s[1].trim();
        }
        return { model: model || '未记录', ratio: ratio || '未记录', style: style || '未记录' };
    }

    function findNoWatermarkImageUrl(obj, depth = 0) {
        if (depth > 8 || !obj) return null;
        if (typeof obj !== 'object') return null;
        if (obj.image_ori_raw && obj.image_ori_raw.url) return obj.image_ori_raw.url;
        if (obj.image && obj.image.url && !obj.image.url.includes('watermark')) return obj.image.url;
        if (obj.raw_url && !obj.raw_url.includes('watermark')) return obj.raw_url;
        for (let key in obj) {
            if (Array.isArray(obj[key])) {
                for (let item of obj[key]) {
                    let found = findNoWatermarkImageUrl(item, depth+1);
                    if (found) return found;
                }
            } else if (typeof obj[key] === 'object') {
                let found = findNoWatermarkImageUrl(obj[key], depth+1);
                if (found) return found;
            }
        }
        return null;
    }

    function extractImagesFromCreations(creations) {
        const images = [];
        for (const cr of creations) {
            const rawUrl = findNoWatermarkImageUrl(cr);
            if (!rawUrl) continue;
            const metadata = extractMetadataFromCreation(cr);
            images.push({
                no_watermark_url: rawUrl,
                width: cr?.image?.width || null,
                height: cr?.image?.height || null,
                model: metadata.model,
                ratio: metadata.ratio,
                style: metadata.style
            });
        }
        return images;
    }

    function extractImagesFromMessages(messages) {
        let images = [];
        for (const msg of messages) {
            for (const block of msg?.content_block || []) {
                const creations = block?.content?.creation_block?.creations;
                if (creations && Array.isArray(creations)) images.push(...extractImagesFromCreations(creations));
            }
        }
        return images;
    }

    function extractImagesFromPatchOps(patchOps) {
        let images = [];
        for (const op of patchOps) {
            const blocks = op?.patch_value?.content_block;
            if (blocks) {
                for (const block of blocks) {
                    const creations = block?.content?.creation_block?.creations;
                    if (creations) images.push(...extractImagesFromCreations(creations));
                }
            }
        }
        return images;
    }

    function findVidInObject(obj, depth = 0) {
        if (depth > 10 || !obj) return null;
        if (Array.isArray(obj)) {
            for (const item of obj) {
                const found = findVidInObject(item, depth + 1);
                if (found) return found;
            }
        } else if (typeof obj === "object") {
            const vid = obj.vid || obj.video_id;
            if (vid && typeof vid === "string" && vid.startsWith("v0")) return vid;
            for (const val of Object.values(obj)) {
                const found = findVidInObject(val, depth + 1);
                if (found) return found;
            }
        }
        return null;
    }

    function extractVideosFromMessages(messages) {
        const videos = [];
        for (const msg of messages) {
            const msgId = String(msg.message_id || "").trim();
            if (!msgId || msgId === "0") continue;
            const vid = findVidInObject(msg);
            if (vid) {
                videoCache.set(msgId, vid);
                videos.push({ vid, messageId: msgId });
            }
        }
        return videos;
    }

    function publishImages(images) {
        if (!images.length) return;
        let added = 0;
        for (const img of images) {
            if (!img.no_watermark_url) continue;
            const existing = imageList.some(i => i.no_watermark_url === img.no_watermark_url);
            if (!existing) { imageList.push(img); added++; }
        }
        if (added > 0) { updateFloatPanel(); scanAndInjectImages(); }
    }

    function publishVideos(videos) {
        if (!videos.length) return;
        let added = 0;
        for (const v of videos) {
            const existing = videoList.some(vid => vid.vid === v.vid);
            if (!existing) { videoList.push(v); added++; }
        }
        if (added > 0) updateFloatPanel();
    }

    if (!window._originalParse) {
        window._originalParse = JSON.parse;
        function traverseAndReplace(obj) {
            if (!obj || typeof obj !== 'object') return;
            if (obj.image && obj.image.image_ori_raw && obj.image.image_ori_raw.url) {
                const rawUrl = obj.image.image_ori_raw.url;
                if (obj.image.image_ori) obj.image.image_ori.url = rawUrl;
                if (obj.image.image_mid) obj.image.image_mid.url = rawUrl;
                if (obj.image.image_thumb) obj.image.image_thumb.url = rawUrl;
                if (obj.image.url && obj.image.url !== rawUrl) obj.image.url = rawUrl;
            }
            if (Array.isArray(obj)) obj.forEach(traverseAndReplace);
            else Object.values(obj).forEach(v => { if (v && typeof v === 'object') traverseAndReplace(v); });
        }
        JSON.parse = function(data) {
            let parsed = window._originalParse.apply(this, arguments);
            if (typeof data === 'string' && data.includes('creations')) {
                try { traverseAndReplace(parsed); console.log('[Hook] 已替换水印'); } catch(e) {}
            }
            return parsed;
        };
        console.log('[Hook] JSON.parse 拦截已启动');
    }

    const processedUrls = new Set();
    function markProcessed(url) { if (url) processedUrls.add(url); }

    async function readSSEStream(stream) {
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const parts = buffer.split("\n\n");
                buffer = parts.pop() || "";
                for (const part of parts) {
                    const match = part.match(/^data: (.+)$/m);
                    if (match) {
                        try {
                            const data = JSON.parse(match[1]);
                            const patchOps = data?.patch_op;
                            if (patchOps) {
                                const images = extractImagesFromPatchOps(patchOps);
                                publishImages(images);
                                for (const op of patchOps) {
                                    const msgId = op?.patch_value?.message_id;
                                    if (msgId) {
                                        const vid = findVidInObject(op.patch_value);
                                        if (vid) publishVideos([{ vid, messageId: msgId }]);
                                    }
                                }
                            }
                        } catch(e) {}
                    }
                }
            }
        } catch(e) { console.warn("[Inject] SSE读取错误", e); }
    }

    const originalFetch = window.fetch;
    window.fetch = function(...args) {
        const url = typeof args[0] === "string" ? args[0] : args[0]?.url;
        if (typeof url === "string" && url.includes("chat/completion")) {
            if (processedUrls.has(url)) return originalFetch.apply(this, args);
            markProcessed(url);
            return originalFetch.apply(this, args).then(async (resp) => {
                const contentType = resp.headers.get("content-type") || "";
                if (!contentType.includes("text/event-stream")) return resp;
                const [stream1, stream2] = resp.body.tee();
                const newResp = new Response(stream1, { status: resp.status, statusText: resp.statusText, headers: resp.headers });
                readSSEStream(stream2);
                return newResp;
            });
        }
        return originalFetch.apply(this, args);
    };

    const originalXHROpen = XMLHttpRequest.prototype.open;
    const originalXHRSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
        this._url = url;
        return originalXHROpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function(...args) {
        this.addEventListener("load", () => {
            if (typeof this._url === "string" && this._url.includes("chain/single")) {
                try {
                    const response = JSON.parse(this.responseText);
                    const messages = response?.downlink_body?.pull_singe_chain_downlink_body?.messages;
                    if (messages) {
                        const images = extractImagesFromMessages(messages);
                        publishImages(images);
                        const videos = extractVideosFromMessages(messages);
                        publishVideos(videos);
                    }
                } catch(e) {}
            }
        });
        return originalXHRSend.apply(this, args);
    };

    function scanInitialData() {
        const routerData = window._ROUTER_DATA;
        if (!routerData) return;
        const cells = routerData?.loaderData?.chat_layout?.trimmedChainRecentConvCells || [];
        for (const cell of cells) {
            const messages = cell?.conversation?.messages || [];
            const images = extractImagesFromMessages(messages);
            publishImages(images);
            const videos = extractVideosFromMessages(messages);
            publishVideos(videos);
        }
    }

    const DOWNLOAD_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

    async function handleImageDownload(imgData, button) {
        if (!imgData.no_watermark_url) { showToast("无水印链接无效", "error"); return; }
        button.disabled = true;
        button.innerHTML = "下载中...";
        const filename = `doubao_${imgData.width && imgData.height ? `${imgData.width}x${imgData.height}_` : ''}${Date.now()}.png`;
        const success = await downloadImageDirect(imgData.no_watermark_url, filename);
        if (success) {
            button.innerHTML = "✓ 已下载";
            button.classList.add("doubao-dl-success");
            setTimeout(() => {
                button.disabled = false;
                button.innerHTML = DOWNLOAD_ICON + " 下载原图";
                button.classList.remove("doubao-dl-success");
            }, 3000);
        } else {
            button.innerHTML = "失败，重试";
            button.classList.add("doubao-dl-error");
            button.disabled = false;
            setTimeout(() => {
                button.innerHTML = DOWNLOAD_ICON + " 下载原图";
                button.classList.remove("doubao-dl-error");
            }, 3000);
            showToast("下载失败，请重试");
        }
    }

    function injectImageButton(imgElement, imgData) {
        if (imgElement.dataset.doubaoInjected) return;
        imgElement.dataset.doubaoInjected = "1";
        let container = imgElement.parentElement;
        for (let i = 0; i < 6 && container && container !== document.body; i++) {
            const rect = container.getBoundingClientRect();
            if (rect.width >= 100 && rect.height >= 80) break;
            container = container.parentElement;
        }
        if (!container) container = imgElement.parentElement;
        if (getComputedStyle(container).position === "static") container.style.position = "relative";
        const button = document.createElement("button");
        button.className = "doubao-dl-btn";
        button.innerHTML = DOWNLOAD_ICON + " 下载原图";
        button.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            handleImageDownload(imgData, button);
        });
        container.appendChild(button);
    }

    function scanAndInjectImages() {
        for (const imgData of imageList) {
            const imgs = document.querySelectorAll(`img[src="${imgData.no_watermark_url}"]`);
            for (const img of imgs) { injectImageButton(img, imgData); }
        }
    }

    function closeModal() {
        if (currentModal && currentModal.parentNode) currentModal.remove();
        currentModal = null;
    }

    function showMediaList(type) {
        if (currentModal) closeModal();
        const modal = document.createElement('div');
        modal.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0,0,0,0.7);
            z-index: 100002;
            display: flex;
            align-items: center;
            justify-content: center;
            font-family: system-ui;
        `;
        const content = document.createElement('div');
        content.style.cssText = `
            background: white;
            width: 80%;
            max-width: 800px;
            max-height: 80%;
            border-radius: 16px;
            overflow: auto;
            padding: 16px;
            position: relative;
        `;
        const title = document.createElement('h3');
        title.textContent = type === 'image' ? `已捕获图片 (${imageList.length})` : `已捕获视频 (${videoList.length})`;
        title.style.margin = '0 0 16px 0';
        content.appendChild(title);
        const closeBtn = document.createElement('button');
        closeBtn.textContent = '✕';
        closeBtn.style.cssText = 'position: absolute; top: 12px; right: 12px; background: none; border: none; font-size: 20px; cursor: pointer;';
        closeBtn.onclick = closeModal;
        content.appendChild(closeBtn);
        const listDiv = document.createElement('div');
        listDiv.style.display = 'flex';
        listDiv.style.flexDirection = 'column';
        listDiv.style.gap = '12px';
        if (type === 'image') {
            if (imageList.length === 0) {
                listDiv.innerHTML = '<div style="text-align:center; color:gray;">暂无图片</div>';
            } else {
                imageList.forEach((img, idx) => {
                    const item = document.createElement('div');
                    item.style.cssText = 'display: flex; align-items: center; gap: 12px; border-bottom: 1px solid #eee; padding: 8px;';
                    const thumb = document.createElement('img');
                    thumb.src = img.no_watermark_url;
                    thumb.style.width = '60px';
                    thumb.style.height = '60px';
                    thumb.style.objectFit = 'cover';
                    thumb.style.borderRadius = '8px';
                    const info = document.createElement('div');
                    info.style.flex = '1';
                    const width = img.width || '?';
                    const height = img.height || '?';
                    info.innerHTML = `
                        <div><strong>图片 ${idx+1}</strong></div>
                        <div style="font-size:12px; color:#555;">模型：${img.model || '未知'}</div>
                        <div style="font-size:12px; color:#555;">比例：${img.ratio || '未知'}</div>
                        <div style="font-size:12px; color:#555;">风格：${img.style || '未知'}</div>
                        <div style="font-size:12px; color:#555;">尺寸：${width} x ${height}</div>
                    `;
                    const downloadBtn = document.createElement('button');
                    downloadBtn.textContent = '⬇️ 下载原图';
                    downloadBtn.style.cssText = `
                        padding: 6px 14px;
                        background: #2563eb;
                        color: white;
                        border: none;
                        border-radius: 20px;
                        font-size: 12px;
                        font-weight: 500;
                        cursor: pointer;
                        transition: background 0.2s;
                        box-shadow: 0 1px 2px rgba(0,0,0,0.1);
                    `;
                    downloadBtn.onmouseenter = () => { downloadBtn.style.background = '#1d4ed8'; };
                    downloadBtn.onmouseleave = () => { downloadBtn.style.background = '#2563eb'; };
                    downloadBtn.onclick = async () => {
                        downloadBtn.disabled = true;
                        downloadBtn.textContent = '下载中...';
                        const filename = `doubao_${img.width}x${img.height}_${Date.now()}_${idx}.png`;
                        const ok = await downloadImageDirect(img.no_watermark_url, filename);
                        if (ok) {
                            showToast('下载成功', 'success');
                            downloadBtn.textContent = '✓ 已下载';
                            setTimeout(() => {
                                downloadBtn.textContent = '⬇️ 下载原图';
                                downloadBtn.disabled = false;
                            }, 2000);
                        } else {
                            showToast('下载失败', 'error');
                            downloadBtn.textContent = '重试';
                            downloadBtn.disabled = false;
                        }
                    };
                    item.appendChild(thumb);
                    item.appendChild(info);
                    item.appendChild(downloadBtn);
                    listDiv.appendChild(item);
                });
            }
        } else if (type === 'video') {
            if (videoList.length === 0) {
                listDiv.innerHTML = '<div style="text-align:center; color:gray;">暂无视频</div>';
            } else {
                for (let idx = 0; idx < videoList.length; idx++) {
                    const v = videoList[idx];
                    const item = document.createElement('div');
                    item.style.cssText = 'display: flex; align-items: center; gap: 12px; border-bottom: 1px solid #eee; padding: 8px;';
                    const placeholder = document.createElement('div');
                    placeholder.style.width = '60px';
                    placeholder.style.height = '60px';
                    placeholder.style.background = '#f0f0f0';
                    placeholder.style.borderRadius = '8px';
                    placeholder.style.display = 'flex';
                    placeholder.style.alignItems = 'center';
                    placeholder.style.justifyContent = 'center';
                    placeholder.innerHTML = '🎬';
                    const info = document.createElement('div');
                    info.style.flex = '1';
                    info.innerHTML = `<div><strong>视频 ${idx+1}</strong></div><div style="font-size:12px; color:#666;">ID: ${v.vid.substring(0, 8)}...</div>`;
                    const downloadBtn = document.createElement('button');
                    downloadBtn.textContent = '⬇️ 下载视频';
                    downloadBtn.style.cssText = `
                        padding: 6px 14px;
                        background: #2563eb;
                        color: white;
                        border: none;
                        border-radius: 20px;
                        font-size: 12px;
                        cursor: pointer;
                    `;
                    downloadBtn.onclick = async () => {
                        downloadBtn.disabled = true;
                        downloadBtn.textContent = '获取中...';
                        const result = await getVideoDownloadUrl(v.messageId, v.vid);
                        if (result.success) {
                            const filename = `doubao_video_${Date.now()}_${idx}.mp4`;
                            const ok = await downloadVideoDirect(v.vid, v.messageId, filename);
                            if (ok) {
                                showToast('视频下载成功', 'success');
                                downloadBtn.textContent = '✓ 已下载';
                                setTimeout(() => { downloadBtn.textContent = '⬇️ 下载视频'; downloadBtn.disabled = false; }, 2000);
                            } else {
                                showToast('下载失败', 'error');
                                downloadBtn.textContent = '重试';
                                downloadBtn.disabled = false;
                            }
                        } else {
                            showToast('获取链接失败', 'error');
                            downloadBtn.textContent = '重试';
                            downloadBtn.disabled = false;
                        }
                    };
                    item.appendChild(placeholder);
                    item.appendChild(info);
                    item.appendChild(downloadBtn);
                    listDiv.appendChild(item);
                }
            }
        }
        content.appendChild(listDiv);
        modal.appendChild(content);
        document.body.appendChild(modal);
        currentModal = modal;
        modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
    }

    async function updateRemainingTimeDisplay() {
        try {
            if (!window.electronAPI || typeof window.electronAPI.getRemainingTime !== 'function') {
                console.error('electronAPI not ready');
                currentRemainingDays = '加载中...';
                const remainingElement = document.getElementById('float-remaining-time');
                if (remainingElement) remainingElement.textContent = currentRemainingDays;
                return;
            }
            const remainingMs = await window.electronAPI.getRemainingTime();
            if (remainingMs === undefined || remainingMs === null) {
                currentRemainingDays = '未激活';
            } else if (remainingMs <= 0) {
                currentRemainingDays = '已过期';
            } else {
                const days = Math.ceil(remainingMs / (1000 * 60 * 60 * 24));
                currentRemainingDays = `${days} 天`;
            }
            const remainingElement = document.getElementById('float-remaining-time');
            if (remainingElement) {
                remainingElement.textContent = currentRemainingDays;
            }
        } catch (err) {
            console.error('获取剩余时间失败', err);
            currentRemainingDays = '获取失败';
            const remainingElement = document.getElementById('float-remaining-time');
            if (remainingElement) remainingElement.textContent = currentRemainingDays;
        }
    }

    function updateFloatPanel() {
        if (!floatPanel) return;
        const imageCount = imageList.length;
        const videoCount = videoList.length;
        const remainingDaysText = currentRemainingDays || '加载中...';
        const panelBody = floatPanel.querySelector('#float-panel-body');
        if (panelBody) {
            panelBody.innerHTML = `
                <div style="display: flex; gap: 12px; padding: 12px 0; border-bottom: 1px solid #e5e7eb; margin-bottom: 12px;">
                    <div id="stat-image" style="flex: 1; text-align: center; cursor: pointer;">
                        <div style="font-size: 22px; font-weight: 700; color: #2563eb;">${imageCount}</div>
                        <div style="font-size: 11px; color: #6b7280;">已捕获图片</div>
                    </div>
                    <div style="width: 1px; background: #e5e7eb;"></div>
                    <div id="stat-video" style="flex: 1; text-align: center; cursor: pointer;">
                        <div style="font-size: 22px; font-weight: 700; color: #2563eb;">${videoCount}</div>
                        <div style="font-size: 11px; color: #6b7280;">已捕获视频</div>
                    </div>
                </div>
                <div style="text-align: center; margin-bottom: 8px; font-size: 12px; color: #2563eb;">
                    ⏰ 剩余有效期：<span id="float-remaining-time">${remainingDaysText}</span>
                </div>
                <button id="float-refresh-btn" style="width: 100%; padding: 8px; background: #f3f4f6; border: 1px solid #e5e7eb; border-radius: 8px; font-size: 13px; cursor: pointer;">🔄 刷新统计</button>
                <div style="text-align: center; font-size: 11px; color: #9ca3af; margin-top: 12px;">豆包增强版 v1.6</div>
            `;
            const statImage = floatPanel.querySelector('#stat-image');
            const statVideo = floatPanel.querySelector('#stat-video');
            if (statImage) statImage.addEventListener('click', () => showMediaList('image'));
            if (statVideo) statVideo.addEventListener('click', () => showMediaList('video'));
            const refreshBtn = floatPanel.querySelector('#float-refresh-btn');
            if (refreshBtn) {
                refreshBtn.addEventListener('click', () => {
                    scanInitialData();
                    updateFloatPanel();
                    scanAndInjectImages();
                    showToast("已刷新统计", "success");
                });
            }
        }
    }

    function createFloatPanel() {
        if (floatPanel) return;
        floatPanel = document.createElement('div');
        floatPanel.id = 'doubao-float-panel';
        floatPanel.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            width: 280px;
            background: white;
            border-radius: 12px;
            box-shadow: 0 10px 40px rgba(0,0,0,0.2);
            z-index: 99998;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
            overflow: hidden;
        `;
        floatPanel.innerHTML = `
            <div id="float-panel-header" style="padding: 12px 16px; background: #2563eb; color: white; cursor: move; user-select: none;">
                <div style="display: flex; align-items: center; justify-content: space-between;">
                    <div><span style="font-size: 18px;">🔑</span> <span style="font-weight: 600;">豆包无水印下载</span></div>
                    <div><button id="float-minimize-btn" style="background:none; border:none; color:white; cursor:pointer; font-size:16px;">−</button>
                    <button id="float-close-btn" style="background:none; border:none; color:white; cursor:pointer; font-size:16px;">✕</button></div>
                </div>
                <div style="font-size: 13px; color: #e0e7ff; margin-top: 6px; text-align: center;">微信：Ted9498 | QQ：395023711</div>
            </div>
            <div id="float-panel-body" style="padding: 16px;"></div>
        `;
        document.body.appendChild(floatPanel);
        updateFloatPanel();
        const header = floatPanel.querySelector('#float-panel-header');
        header.addEventListener('mousedown', startDrag);
        const minimizeBtn = floatPanel.querySelector('#float-minimize-btn');
        const closeBtn = floatPanel.querySelector('#float-close-btn');
        minimizeBtn.addEventListener('click', () => {
            const body = floatPanel.querySelector('#float-panel-body');
            if (body.style.display === 'none') {
                body.style.display = 'block';
                minimizeBtn.textContent = '−';
            } else {
                body.style.display = 'none';
                minimizeBtn.textContent = '+';
            }
        });
        closeBtn.addEventListener('click', () => { floatPanel.style.display = 'none'; });
    }

    function startDrag(e) {
        if (e.target.tagName === 'BUTTON') return;
        isDragging = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        const rect = floatPanel.getBoundingClientRect();
        panelStartX = rect.left;
        panelStartY = rect.top;
        document.addEventListener('mousemove', onDrag);
        document.addEventListener('mouseup', stopDrag);
        floatPanel.style.transition = 'none';
    }
    function onDrag(e) {
        if (!isDragging) return;
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        let newLeft = panelStartX + dx;
        let newTop = panelStartY + dy;
        const maxX = window.innerWidth - floatPanel.offsetWidth;
        const maxY = window.innerHeight - floatPanel.offsetHeight;
        newLeft = Math.max(0, Math.min(newLeft, maxX));
        newTop = Math.max(0, Math.min(newTop, maxY));
        floatPanel.style.left = newLeft + 'px';
        floatPanel.style.top = newTop + 'px';
        floatPanel.style.right = 'auto';
        floatPanel.style.bottom = 'auto';
    }
    function stopDrag() {
        isDragging = false;
        document.removeEventListener('mousemove', onDrag);
        document.removeEventListener('mouseup', stopDrag);
        floatPanel.style.transition = '';
    }

    async function init() {
        console.log("[Inject] 豆包增强版 v1.6 启动 (剩余时间显示)");
        createFloatPanel();
        scanInitialData();
        // 延迟一下确保 API 就绪
        setTimeout(async () => {
            await updateRemainingTimeDisplay();
        }, 500);
        if (remainingTimer) clearInterval(remainingTimer);
        remainingTimer = setInterval(updateRemainingTimeDisplay, 5000);
        const observer = new MutationObserver(() => { scanAndInjectImages(); });
        observer.observe(document.body, { childList: true, subtree: true });
        setInterval(() => { updateFloatPanel(); }, 5000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
