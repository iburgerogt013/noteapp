// Voegt de rechten toe die de Android-app nodig heeft:
//  - CAMERA: om de QR-code van een ander apparaat te scannen
//  - INTERNET / netwerkstatus: voor de rechtstreekse verbinding tussen apparaten
// Wordt automatisch uitgevoerd na `npm run android:init`.
import fs from 'node:fs';

const file = 'android/app/src/main/AndroidManifest.xml';
let xml = fs.readFileSync(file, 'utf8');
const perms = [
  'android.permission.CAMERA',
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_WIFI_STATE',
  'android.permission.CHANGE_WIFI_MULTICAST_STATE',
];
for (const p of perms) {
  if (!xml.includes(`android:name="${p}"`)) {
    xml = xml.replace('</manifest>', `    <uses-permission android:name="${p}" />\n</manifest>`);
  }
}
if (!xml.includes('android.hardware.camera')) {
  xml = xml.replace('</manifest>', '    <uses-feature android:name="android.hardware.camera" android:required="false" />\n</manifest>');
}
// Back-ups via Google zijn uit: de notities horen alleen op je eigen apparaten.
xml = xml.replace(/android:allowBackup="true"/, 'android:allowBackup="false"');
fs.writeFileSync(file, xml);
console.log('Android-rechten bijgewerkt:', file);
