import { expect, test, type TestInfo } from '@playwright/test';
import { assertVisual, launchApplication, simulatorAppPath, waitForHall } from '../device';
import { captureFailure } from '../diagnostics';
import { selectLanguage, tap } from '../navigation';
import { withAndroidProxy } from '../proxy';
import { gameReady } from '../game-controls';
import { waitForHallAfterLaunchHold } from '../launch-recovery';
import { captureLaunchBranding, launchScreenshot, verifyLaunchCapture } from '../launch-capture';
import { recordNativeVideoFrames, type RecordedFrames } from '../video-frames';
import { semanticTransitionMinimumFrames } from '../video-timeline';
import { launchArtworkTemplate } from '../launch-artwork';
import { frameColorDistance } from '../animation-transition';
import { baselinePath } from '../baseline-path.mjs';
import { readFileSync } from 'node:fs';
import { launchConnectionDiagnosticCapture } from '../connection-diagnostic-capture';
import type { NativeDevice } from '../native-device';

const locale = process.env.IOS_LOCALE || 'en';
if (['all', 'guest'].includes(process.env.IOS_GROUP || 'all')) {
  test(`${locale} launch_branding full screen while initialization waits`, async ({}, info) => {
    test.setTimeout(1_200_000);
    await withAndroidProxy(async proxy => {
      const device = await launchApplication();
      const diagnostics = launchConnectionDiagnosticCapture(locale, info);
      try {
        await waitForHall(device);
        await selectLanguage(device, locale);
        await proxy.command('android/launch-network', { hold: true });
        await diagnostics.start(device.udid);
        await device.restart();
        await device.wait({ res: 'staging-confirmation-input' }, { timeout: 120000 });
        const confirmation = { en: 'CONFIRM', 'zh-Hans': '确认', 'zh-Hant': '確認' }[locale];
        expect(confirmation).toBeDefined();
        await device.fill({ res: 'staging-confirmation-input' }, confirmation!);
        await device.hideKeyboard();
        const button = await gameReady(device, 'confirm-button');
        expect(button.enabled).toBe(true);
        // 等健康检查真实超时，再通过确认按钮触发正常初始化窗口。
        await expect.poll(async () => {
          const network = await proxy.command<{ requested: number; lastRequestedAt: number }>('android/launch-network');
          expect(network.requested).toBeGreaterThan(0);
          return Date.now() - network.lastRequestedAt;
        }, { timeout: 30000, intervals: [500] }).toBeGreaterThan(6000);
        // 先让 Simulator 开始录制真实帧，再点确认。慢 runner 的 simctl 单帧截图
        // 曾耗时 7–10 秒，应用已到大厅；录像保留了同一启动窗口内的原始帧。
        let captured: Awaited<ReturnType<typeof captureLaunchBranding>> | undefined;
        const frames = await recordNativeVideoFrames(device, 'launch-branding-window',
          { x: 0, y: 0, ...device.screenSize }, async () => {
            await tap(device, 'confirm-button');
            // 健康请求只有5秒窗口：一轮并行采集后即释放，像素验证离线执行。
            captured = await captureLaunchBranding({ nodes: () => device.nodes(),
              screenshot: () => launchScreenshot(device.udid, device.screenSize),
              release: () => proxy.command('android/launch-network', { hold: false }) });
          // This is a held, static launch screen. XCTest encoded only nine
          // distinct frames across 9.3 seconds in 39908210553. Require valid
          // timestamps, then prove the complete artwork and native brand text
          // in the independent screenshot (or a frame from this same video).
          }, info, 500, semanticTransitionMinimumFrames, undefined, 'xctest');
        if (!captured) throw new Error('启动录屏结束后缺少原生截图');
        await verifyBrandingEvidence(captured, frames, device.screenSize, info);
        const recovery = await waitForHallAfterLaunchHold(device);
        await info.attach('launch-health-recovery', { body: JSON.stringify(recovery), contentType: 'application/json' });
        await diagnostics.verify();
      } catch (error) { await captureFailure(device, info); throw error; }
      finally {
        try { await proxy.command('android/launch-network', { hold: false }); }
        finally { await diagnostics.close().finally(() => device.close()); }
      }
    });
  });
}

type BrandingCapture = Awaited<ReturnType<typeof captureLaunchBranding>>;
type ImageVerifier = (bytes: Buffer) => ReturnType<typeof verifyLaunchCapture>;
const missingArtwork = '截图不是完整无遮挡的发布包启动插画';
const missingBrandText = '启动页缺少真实可见的品牌文字像素';

/** 同一视频中只接受通过完整原生画面检查的第一帧。 */
function findVerifiedLaunchFrame(frames: RecordedFrames, verify: ImageVerifier) {
  for (const [index, bytes] of frames.entries()) {
    try { return { index, bytes, evidence: verify(bytes) }; }
    catch (error) {
      if (!(error instanceof Error) || ![missingArtwork, missingBrandText].includes(error.message)) throw error;
    }
  }
}

/** 仅在原图超出健康窗口且已释放请求时，才回退至同轮的真实视频帧。 */
function chooseBrandingImage(capture: BrandingCapture, frames: RecordedFrames, verify: ImageVerifier) {
  try { return { index: undefined, bytes: capture.bytes, evidence: verify(capture.bytes) }; }
  catch (error) {
    if (!(error instanceof Error) || error.message !== missingArtwork
      || !capture.releasedByBudget || capture.elapsedMs <= 4000) throw error;
    const frame = findVerifiedLaunchFrame(frames, verify);
    if (!frame) throw error;
    return frame;
  }
}

/** 归档完整画面、实际采集时间与视觉比较结果，不改变既有截图门槛。 */
async function verifyBrandingEvidence(capture: BrandingCapture, frames: RecordedFrames,
  size: NativeDevice['screenSize'], info: TestInfo): Promise<void> {
  await info.attach('launch-capture-window', { body: JSON.stringify({ elapsedMs: capture.elapsedMs,
    releasedByBudget: capture.releasedByBudget }), contentType: 'application/json' });
  await info.attach('launch-branding-captured', { body: capture.bytes, contentType: 'image/png' });
  const reference = launchArtworkTemplate(await simulatorAppPath(), size.width, size.height);
  const { index, bytes, evidence } = chooseBrandingImage(capture, frames,
    image => verifyLaunchCapture(image, capture.nodes, size, reference));
  if (index !== undefined) {
    await info.attach('launch-branding-video-frame-selection', { body: JSON.stringify({
      source: 'same-real-simulator-video', frameIndex: index,
      originalTimestampMs: frames.timestampsMs?.[index], lateScreenshotElapsedMs: capture.elapsedMs,
    }), contentType: 'application/json' });
    await info.attach('launch-branding-selected-video-frame', { body: bytes, contentType: 'image/png' });
  }
  await info.attach('launch-capture-evidence', { body: JSON.stringify(evidence), contentType: 'application/json' });
  if (index !== undefined && process.env.IOS_VISUAL_MODE === 'compare') {
    // 只有 H.264 回退帧使用原有容差，且已通过全屏原生画面验证。
    const name = `${locale}-launch-branding.png`;
    await info.attach(name, { body: bytes, contentType: 'image/png' });
    expect(frameColorDistance(bytes, readFileSync(baselinePath(name))),
      '视频回退的完整启动页须接近已审查基准').toBeLessThanOrEqual(12);
  } else await assertVisual(bytes, `${locale}-launch-branding`, info);
}
