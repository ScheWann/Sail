import { Typography, Progress } from 'antd';

const { Text } = Typography;

interface GlobalLoadingOverlayProps {
  progress: number;
  loadingText: string;
}

const GlobalLoadingOverlay = ({ progress, loadingText }: GlobalLoadingOverlayProps) => {
  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100vw',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        background: '#0a1929',
        overflow: 'hidden',
        zIndex: 9999,
      }}
    >
      <img
        src={`${import.meta.env.BASE_URL}Images/Sail_with_text_without_background_cropped.png`}
        alt="Sail logo"
        style={{
          width: '220px',
          height: '220px',
          objectFit: 'contain',
          marginBottom: '16px',
        }}
      />
      <Text
        style={{
          fontSize: '15px',
          color: 'rgba(255, 255, 255, 0.65)',
          display: 'block',
          maxWidth: '400px',
          lineHeight: 1.6,
          textAlign: 'center',
          marginBottom: '50px',
        }}
      >
        Interactive Visual Analytics for Multi-Omics 3D Chromatin
      </Text>

      <div
        style={{
          width: '400px',
          padding: '32px 40px',
          background: 'rgba(30, 41, 59, 0.95)',
          borderRadius: '12px',
          border: '1px solid rgba(100, 116, 139, 0.5)',
        }}
      >
        <Text
          style={{
            fontSize: '15px',
            color: 'rgba(255, 255, 255, 0.85)',
            display: 'block',
            marginBottom: '20px',
            textAlign: 'center',
          }}
        >
          {loadingText}
        </Text>

        <Progress
          percent={progress}
          strokeColor={{
            '0%': '#64748b',
            '100%': '#94a3b8',
          }}
          railColor="rgba(100, 116, 139, 0.3)"
          format={(percent) => <span style={{ color: '#fff' }}>{percent}%</span>}
          style={{ marginBottom: '8px' }}
        />

        <Text
          style={{
            fontSize: '12px',
            color: 'rgba(255, 255, 255, 0.5)',
            display: 'block',
            textAlign: 'center',
            marginTop: '16px',
          }}
        >
          Loading chromosome structure and annotation data...
        </Text>
      </div>
    </div>
  );
};

export default GlobalLoadingOverlay;
