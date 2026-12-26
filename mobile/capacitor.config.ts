import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'ru.agentseo.circle',
  appName: 'Evening Circle',
  webDir: 'www',
  backgroundColor: '#060b0c',
  server: {
    url: 'https://circle.agentseo.ru',
    errorPath: 'offline.html',
  },
  plugins: {
    SystemBars: { style: 'DARK' },
    LocalNotifications: { smallIcon: 'ic_stat_circle', iconColor: '#ffbe78' },
  },
}

export default config
