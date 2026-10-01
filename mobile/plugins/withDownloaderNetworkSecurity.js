const fs = require('node:fs/promises');
const path = require('node:path');
const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');

const NETWORK_SECURITY_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <!-- The user can connect an HTTP downloader at any LAN IP address. -->
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
</network-security-config>
`;

function withDownloaderNetworkSecurity(config) {
  config = withAndroidManifest(config, (modConfig) => {
    const application = modConfig.modResults.manifest.application?.[0];
    if (!application) throw new Error('Android manifest is missing its application element');
    application.$ ??= {};
    application.$['android:networkSecurityConfig'] = '@xml/tomato_network_security_config';
    return modConfig;
  });

  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const xmlDirectory = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'res',
        'xml',
      );
      await fs.mkdir(xmlDirectory, { recursive: true });
      await fs.writeFile(
        path.join(xmlDirectory, 'tomato_network_security_config.xml'),
        NETWORK_SECURITY_CONFIG,
        'utf8',
      );
      return modConfig;
    },
  ]);
}

module.exports = withDownloaderNetworkSecurity;
