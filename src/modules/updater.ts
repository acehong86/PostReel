import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { isTauriEnv } from './types';

export const APP_VERSION = '0.1.3';

export interface UpdateCheckOutcome {
  available: boolean;
  version?: string;
  body?: string;
  update?: Update;
  message: string;
  isError?: boolean;
}

export async function checkAppUpdate(): Promise<UpdateCheckOutcome> {
  if (!isTauriEnv()) {
    return {
      available: false,
      message: '데스크톱 앱 환경에서만 자동 업데이트를 확인할 수 있습니다.',
    };
  }
  try {
    const update = await check();
    if (update) {
      return {
        available: true,
        version: update.version,
        body: update.body || '새로운 기능과 안정성 개선이 포함되었습니다.',
        update,
        message: `새 버전 v${update.version}을 사용할 수 있습니다. (현재 v${APP_VERSION})`,
      };
    }
    return {
      available: false,
      message: `최신 버전(v${APP_VERSION})을 사용 중입니다.`,
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const friendly = /404|Not Found/i.test(raw)
      ? `아직 게시된 릴리스가 없거나 최신 버전(v${APP_VERSION})입니다.`
      : `업데이트 확인 오류: ${raw}`;
    return {
      available: false,
      message: friendly,
      isError: !/404|Not Found/i.test(raw),
    };
  }
}

export async function installAppUpdate(
  update: Update,
  onProgress?: (pct: number, text: string) => void
): Promise<void> {
  let total = 0;
  let downloaded = 0;

  await update.downloadAndInstall((event) => {
    if (event.event === 'Started') {
      total = event.data.contentLength || 0;
      onProgress?.(5, '업데이트 파일 다운로드 시작...');
    } else if (event.event === 'Progress') {
      downloaded += event.data.chunkLength;
      const pct = total > 0 ? Math.min(95, Math.round((downloaded / total) * 90) + 5) : 50;
      const mb = (downloaded / (1024 * 1024)).toFixed(1);
      onProgress?.(pct, `다운로드 중... (${mb} MB)`);
    } else if (event.event === 'Finished') {
      onProgress?.(100, '설치 완료 — 앱을 재시작합니다...');
    }
  });

  await relaunch();
}
