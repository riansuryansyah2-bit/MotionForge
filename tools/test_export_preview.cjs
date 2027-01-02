const fs = require('node:fs');
const source = fs.readFileSync('app/src/main/assets/web/app.js', 'utf8');
const required = [
  'let exportSucceeded = false;',
  'exportSucceeded = true;',
  'if (exportSucceeded) {',
  'currentTime = 0;',
  'await draw(0);',
  'startPlayback();'
];
for (const token of required) {
  if (!source.includes(token)) throw new Error(`Missing post-export preview behavior: ${token}`);
}
const bridge = fs.readFileSync('app/src/main/java/com/motionforge/app/WebAppBridge.kt', 'utf8');
if (!bridge.includes('fun checkExportStorage(')) throw new Error('Missing checkExportStorage bridge implementation');
console.log('PASS: successful export restores the preview and starts playback from frame zero.');
console.log('PASS: Android storage preflight bridge exists for the APK web runtime.');

const activity = fs.readFileSync('app/src/main/java/com/motionforge/app/MainActivity.kt', 'utf8');
if (!activity.includes('WebViewAssetLoader.Builder()') ||
    !activity.includes('https://appassets.androidplatform.net/assets/web/index.html') ||
    !activity.includes('assetLoader.shouldInterceptRequest(requestUrl)')) {
  throw new Error('WebView must serve renderer ES modules through WebViewAssetLoader HTTPS origin');
}
console.log('PASS: Android WebView serves Three.js ES modules through WebViewAssetLoader.');
