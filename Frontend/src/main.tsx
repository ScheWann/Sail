import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ConfigProvider, theme } from 'antd'
import './index.css'
import App from './App.tsx'

// Static message.* toasts render outside the app tree, so their holder gets the dark panel theme
// here: cyan success, teal info, amber warning, rose error.
ConfigProvider.config({
  holderRender: (children) => (
    <ConfigProvider
      theme={{
        algorithm: theme.darkAlgorithm,
        token: {
          colorText: 'rgba(255, 255, 255, 0.9)',
          colorSuccess: '#00d9ff',
          colorInfo: 'rgb(96, 165, 180)',
          colorWarning: '#D8A865',
          colorError: '#ff4d6d',
          borderRadiusLG: 8,
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
        },
        components: {
          Message: {
            contentBg: 'rgba(30, 41, 59, 0.98)',
          },
        },
      }}
    >
      {children}
    </ConfigProvider>
  ),
})

// antd's click wave reads as a white flash on the dark panels.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider wave={{ disabled: true }}>
      <App />
    </ConfigProvider>
  </StrictMode>,
)
