const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Recipes and photos move when Android sets up a new phone from the old one,
 * and never go to Google's cloud backup. Saved API keys stay out of both: their
 * encryption key cannot leave the phone. The photo folders match MEDIA_DIRS in
 * lib/media.ts.
 */
const PREFS = `<include domain="sharedpref" path="."/>
    <exclude domain="sharedpref" path="SecureStore"/>`;

const FILES = {
  // Android 11 and older. Recipes stay out: these rules cannot keep them out of
  // the cloud on every one of those versions.
  'backup_rules.xml': `<full-backup-content>
    ${PREFS}
</full-backup-content>
`,
  'data_extraction_rules.xml': `<data-extraction-rules>
  <cloud-backup>
    ${PREFS}
  </cloud-backup>
  <device-transfer>
    ${PREFS}
    <include domain="file" path="SQLite"/>
    <include domain="file" path="cook-photos"/>
    <include domain="file" path="recipe-photos"/>
  </device-transfer>
</data-extraction-rules>
`,
};

module.exports = function withPhoneTransferBackup(config) {
  config = withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.$['android:fullBackupContent'] = '@xml/backup_rules';
    app.$['android:dataExtractionRules'] = '@xml/data_extraction_rules';
    return mod;
  });
  return withDangerousMod(config, [
    'android',
    (mod) => {
      const dir = path.join(mod.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      fs.mkdirSync(dir, { recursive: true });
      for (const [name, xml] of Object.entries(FILES)) {
        fs.writeFileSync(path.join(dir, name), `<?xml version="1.0" encoding="utf-8"?>\n${xml}`);
      }
      return mod;
    },
  ]);
};
