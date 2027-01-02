// 读取本次冷启动专用模拟器的数据文件，把已验证的透明度与原生目标对应起来。
import { execFileSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type TestInfo } from '@playwright/test';
import type { NativeDevice, NativeLayoutNode } from './native-device';
import { launchAnimationTarget, verifyLaunchAnimationTrace } from './launch-animation-trace.mjs';

export async function prepareLaunchAnimationTrace(device: NativeDevice) {
  const container = execFileSync('xcrun', ['simctl', 'get_app_container', device.udid, device.bundleId, 'data'],
    { encoding: 'utf8', timeout: 20_000 }).trim();
  if (!container.startsWith('/')) throw new Error('找不到本次运行的模拟器应用数据目录。');
  const file = join(container, 'Library', 'Caches', 'laiwan-animation-diagnostics.json');
  // Appium 建立会话时已启动过一次。终止后删除旧诊断，再从同一录屏动作重新启动。
  await rm(file, { force: true });
  return file;
}

export async function assertLaunchAnimationDiagnostics(device: NativeDevice, file: string, info: TestInfo) {
  let decoded: unknown;
  await expect.poll(async () => {
    decoded = await readTrace(file);
    return decoded !== undefined;
  }, { timeout: 5000, message: '本次冷启动未写入完整动画诊断。' }).toBe(true);
  const trace = verifyLaunchAnimationTrace(decoded);
  const layout = await device.layoutNodes();
  const matches = layout.flatMap(layoutDescendants).filter(node => node.res === launchAnimationTarget);
  if (matches.length !== 1 || !isOnScreen(matches[0], device.screenSize)) {
    throw new Error('本轮启动画面中没有唯一的实际品牌动画目标。');
  }
  await info.attach('launch-branding-animation-diagnostics', { contentType: 'application/json',
    body: JSON.stringify({ trace, targetBounds: matches[0].bounds }) });
  await info.attach('launch-branding-animation-finished', { contentType: 'image/png', body: await device.nativeScreenshot() });
}

async function readTrace(file: string): Promise<unknown> {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    // 写入动画终态时可能短暂读取空文件或部分 JSON，稍后再次读取。
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function layoutDescendants(node: NativeLayoutNode): NativeLayoutNode[] {
  return [node, ...node.children.flatMap(layoutDescendants)];
}

function isOnScreen(node: NativeLayoutNode, screen: { width: number; height: number }) {
  const { x, y, width, height } = node.bounds;
  return width > 0 && height > 0 && x < screen.width && y < screen.height && x + width > 0 && y + height > 0;
}
