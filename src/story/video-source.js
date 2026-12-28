// A pool video is streamed by the media element (native Range requests); only revoke URLs we created.
export function setVideoSource(el, assets, file) {
  const url = assets.externalFiles?.[file];
  if (url) {
    el.crossOrigin = "anonymous"; // before src: WebGL must be able to read frames
    el.src = url;
    return () => {};
  }
  const type = /\.mp4$/i.test(file) ? "video/mp4" : "video/webm";
  const blob = URL.createObjectURL(new Blob([assets.bytes(file)], { type }));
  el.src = blob;
  return () => URL.revokeObjectURL(blob);
}
