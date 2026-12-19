import * as Application from 'expo-application';
import * as FileSystemLegacy from 'expo-file-system/legacy';
import { File, Paths } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import * as Updates from 'expo-updates';
import React, { useRef, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { fetchLatestRelease, formatFileSize, GITHUB_RELEASES_URL, isNewerRelease, type AppRelease } from './appUpdates';
import { styles } from './appStyles';

type OtaPhase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'current' | 'error' | 'disabled';
type ApkPhase = 'idle' | 'checking' | 'available' | 'downloading' | 'installing' | 'current' | 'no-release' | 'error';

type UpdateCenterProps = {
  visible: boolean;
  onClose: () => void;
};

export default function UpdateCenter({ visible, onClose }: UpdateCenterProps) {
  const apkDownloadController = useRef<AbortController | null>(null);
  const canUseOta = Updates.isEnabled && !__DEV__;
  const appVersion = Application.nativeApplicationVersion || '1.0.0';
  const [otaPhase, setOtaPhase] = useState<OtaPhase>(canUseOta ? 'idle' : 'disabled');
  const [otaMessage, setOtaMessage] = useState(canUseOta
    ? '检查 preview 通道中的轻量更新。'
    : '当前安装包未配置 EAS 热更新通道，完成 EAS 项目配置并重装 APK 后可用。');
  const [apkPhase, setApkPhase] = useState<ApkPhase>('idle');
  const [apkMessage, setApkMessage] = useState('从本项目的 GitHub Releases 检查 preview / 最新安装包。');
  const [latestRelease, setLatestRelease] = useState<AppRelease | null>(null);
  const [apkProgress, setApkProgress] = useState('');
  const closeUpdateCenter = () => {
    apkDownloadController.current?.abort();
    onClose();
  };

  const checkOta = async () => {
    if (!canUseOta) return;
    setOtaPhase('checking');
    setOtaMessage('正在检查热更新…');
    try {
      const result = await Updates.checkForUpdateAsync();
      if (result.isAvailable) {
        setOtaPhase('available');
        setOtaMessage('发现可用更新，下载后重启应用即可生效。');
      } else {
        setOtaPhase('current');
        setOtaMessage('当前已是最新热更新。');
      }
    } catch (error) {
      setOtaPhase('error');
      setOtaMessage(`热更新检查失败：${errorMessage(error)}`);
    }
  };

  const installOta = async () => {
    if (!canUseOta) return;
    if (otaPhase === 'ready') {
      await Updates.reloadAsync();
      return;
    }
    if (otaPhase !== 'available') {
      await checkOta();
      return;
    }
    setOtaPhase('downloading');
    setOtaMessage('正在下载热更新…');
    try {
      const result = await Updates.fetchUpdateAsync();
      if (!result.isNew) {
        setOtaPhase('current');
        setOtaMessage('没有需要安装的新热更新。');
        return;
      }
      setOtaPhase('ready');
      setOtaMessage('热更新已下载，重启应用后生效。');
    } catch (error) {
      setOtaPhase('error');
      setOtaMessage(`热更新下载失败：${errorMessage(error)}`);
    }
  };

  const checkApk = async () => {
    setApkPhase('checking');
    setApkMessage('正在读取本项目的最新 Release（含 preview）…');
    setLatestRelease(null);
    setApkProgress('');
    try {
      const release = await fetchLatestRelease();
      if (!release) {
        setApkPhase('no-release');
        setApkMessage('GitHub Releases 暂无可下载的 APK；发布带 .apk 附件的 Release（含 preview）后会在这里显示。');
        return;
      }
      setLatestRelease(release);
      const kindLabel = release.prerelease ? '预览版' : '正式版';
      if (isNewerRelease(release, appVersion)) {
        setApkPhase('available');
        setApkMessage(`发现${kindLabel}更新 v${release.version} · ${formatFileSize(release.assetSize)}`);
      } else {
        setApkPhase('current');
        setApkMessage(`当前已是最新版本（GitHub ${kindLabel} v${release.version}）。`);
      }
    } catch (error) {
      setApkPhase('error');
      setApkMessage(`完整 APK 检查失败：${errorMessage(error)}`);
    }
  };

  const downloadAndInstallApk = async () => {
    if (!latestRelease || apkPhase !== 'available') return;
    if (Platform.OS !== 'android') {
      setApkPhase('error');
      setApkMessage('完整 APK 安装目前只支持 Android。');
      return;
    }
    setApkPhase('downloading');
    setApkMessage(`正在下载 v${latestRelease.version} 安装包…`);
    setApkProgress('');
    const controller = new AbortController();
    apkDownloadController.current = controller;
    try {
      const destination = new File(Paths.cache, `TomatoReader-v${latestRelease.version}.apk`);
      const apk = await File.downloadFileAsync(latestRelease.downloadUrl, destination, {
        idempotent: true,
        signal: controller.signal,
        onProgress: ({ bytesWritten, totalBytes }) => {
          if (totalBytes > 0) setApkProgress(`${Math.min(100, Math.floor(bytesWritten / totalBytes * 100))}%`);
          else setApkProgress(formatFileSize(bytesWritten));
        },
      });
      if (!apk.size || apk.size !== latestRelease.assetSize) {
        apk.delete();
        throw new Error('下载文件大小与 GitHub Release 记录不一致，已取消安装');
      }
      apkDownloadController.current = null;
      setApkPhase('installing');
      setApkMessage('下载完成，正在打开 Android 安装器…');
      const contentUri = await FileSystemLegacy.getContentUriAsync(apk.uri);
      closeUpdateCenter();
      await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
        data: contentUri,
        type: 'application/vnd.android.package-archive',
        flags: 1,
      });
      setApkMessage('安装器已关闭；如果已完成安装，新版本将在重新打开应用后生效。');
      setApkPhase('available');
    } catch (error) {
      if (controller.signal.aborted) {
        setApkPhase('available');
        setApkMessage('APK 下载已取消。');
        return;
      }
      setApkPhase('error');
      setApkMessage(`APK 下载或安装器启动失败：${errorMessage(error)}`);
    } finally {
      if (apkDownloadController.current === controller) apkDownloadController.current = null;
    }
  };

  const handleApkAction = () => apkPhase === 'available'
    ? void downloadAndInstallApk()
    : void checkApk();

  const otaActionLabel = otaPhase === 'checking' ? '检查中…'
    : otaPhase === 'downloading' ? '下载中…'
      : otaPhase === 'available' ? '下载更新'
        : otaPhase === 'ready' ? '立即重启'
          : canUseOta ? '检查热更新' : '未配置';
  const apkActionLabel = apkPhase === 'checking' ? '检查中…'
    : apkPhase === 'downloading' ? `下载中${apkProgress ? ` ${apkProgress}` : '…'}`
      : apkPhase === 'installing' ? '正在打开…'
        : apkPhase === 'available' ? '下载并安装'
          : '检查完整 APK';

  return (
    <Modal transparent visible={visible} animationType="slide" statusBarTranslucent onRequestClose={closeUpdateCenter}>
      <View style={styles.updateCenterBackdrop}>
        <View style={styles.updateCenterCard}>
          <View style={styles.updateCenterHeader}>
            <View style={styles.updateCenterHeading}>
              <Text style={styles.updateCenterTitle}>更新中心</Text>
              <Text style={styles.updateCenterCaption}>当前版本 v{appVersion}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭更新中心" style={styles.bookManagerClose} onPress={closeUpdateCenter}>
              <Text style={styles.bookManagerCloseText}>关闭</Text>
            </Pressable>
          </View>

          <ScrollView style={styles.updateCenterScroll} contentContainerStyle={styles.updateCenterContent} showsVerticalScrollIndicator={false}>
            <View style={styles.updateChannelCard}>
              <View style={styles.updateChannelHeading}>
                <View style={styles.updateChannelGlyph}><Text style={styles.updateChannelGlyphText}>↻</Text></View>
                <View style={styles.updateChannelCopy}>
                  <Text style={styles.updateChannelTitle}>热更新</Text>
                  <Text style={styles.updateChannelCaption}>更新界面和阅读体验，无需重新下载完整 APK。</Text>
                </View>
              </View>
              <Text style={styles.updateChannelMessage}>{otaMessage}</Text>
              <Pressable
                accessibilityRole="button"
                disabled={!canUseOta || otaPhase === 'checking' || otaPhase === 'downloading'}
                style={({ pressed }) => [styles.updateChannelAction, (!canUseOta || otaPhase === 'checking' || otaPhase === 'downloading') && styles.updateChannelActionDisabled, pressed && styles.pressed]}
                onPress={() => void (otaPhase === 'available' || otaPhase === 'ready' ? installOta() : checkOta())}
              >
                {otaPhase === 'checking' || otaPhase === 'downloading'
                  ? <ActivityIndicator size="small" color="#fffaf4" />
                  : <Text style={styles.updateChannelActionText}>{otaActionLabel}</Text>}
              </Pressable>
              <Text style={styles.updateChannelFootnote}>热更新只覆盖 JavaScript、样式和静态资源；原生代码、权限或 SDK 变更需要完整 APK。</Text>
            </View>

            <View style={styles.updateChannelCard}>
              <View style={styles.updateChannelHeading}>
                <View style={[styles.updateChannelGlyph, styles.updateChannelGlyphApk]}><Text style={[styles.updateChannelGlyphText, styles.updateChannelGlyphApkText]}>↓</Text></View>
                <View style={styles.updateChannelCopy}>
                  <Text style={styles.updateChannelTitle}>完整 APK</Text>
                  <Text style={styles.updateChannelCaption}>从本项目的 GitHub Releases 获取 Android 安装包。</Text>
                </View>
              </View>
              <Text style={styles.updateChannelMessage}>{apkMessage}</Text>
              {apkPhase === 'checking' || apkPhase === 'downloading' || apkPhase === 'installing'
                ? <ActivityIndicator size="small" color="#b64c3d" style={styles.updateProgressIndicator} />
                : null}
              <Pressable
                accessibilityRole="button"
                disabled={apkPhase === 'checking' || apkPhase === 'downloading' || apkPhase === 'installing'}
                style={({ pressed }) => [styles.updateChannelAction, styles.updateChannelActionApk, (apkPhase === 'checking' || apkPhase === 'downloading' || apkPhase === 'installing') && styles.updateChannelActionDisabled, pressed && styles.pressed]}
                onPress={handleApkAction}
              >
                <Text style={[styles.updateChannelActionText, styles.updateChannelActionApkText]}>{apkActionLabel}</Text>
              </Pressable>
              <Text style={styles.updateChannelFootnote}>安装由 Android 系统确认。覆盖安装需要与当前应用相同的签名密钥，书籍和阅读进度会由系统保留。</Text>
              {latestRelease ? (
                <View style={styles.updateNotes}>
                  <Text style={styles.updateNotesTitle}>v{latestRelease.version} 更新说明</Text>
                  <Text style={styles.updateNotesBody}>{latestRelease.notes || '发布者未填写更新说明。'}</Text>
                </View>
              ) : null}
              <Pressable accessibilityRole="link" accessibilityLabel="打开 GitHub Releases" onPress={() => { void IntentLauncher.startActivityAsync('android.intent.action.VIEW', { data: GITHUB_RELEASES_URL }); }}>
                <Text style={styles.updateReleasesLink}>查看 GitHub Releases</Text>
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
