import { Button, Dropdown, Typography } from 'antd';
import type { MenuProps } from 'antd';
import { useNavigate } from 'react-router-dom';
import { DatabaseOutlined, UploadOutlined } from '@ant-design/icons';

const { Title, Text } = Typography;

const HomePage = () => {
  const navigate = useNavigate();

  const items: MenuProps['items'] = [
    {
      key: 'calu3',
      label: (
        <span style={{ padding: '4px 8px', display: 'block', color: 'rgba(255, 255, 255, 0.85)' }}>
          Calu-3 Cell Line
        </span>
      ),
      onClick: () => navigate('/viewer'),
    },
  ];

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        background: '#0a1929',
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div style={{ textAlign: 'center', marginBottom: '60px' }}>
        <Title
          level={1}
          style={{
            fontSize: '42px',
            fontWeight: 600,
            color: '#fff',
            marginBottom: '16px',
            letterSpacing: '-0.5px',
          }}
        >
          ChromVIS
        </Title>
        <Text
          style={{
            fontSize: '17px',
            color: 'rgba(255, 255, 255, 0.65)',
            display: 'block',
            maxWidth: '400px',
            lineHeight: 1.6,
          }}
        >
          3D Chromosome Structure Visualization
        </Text>
      </div>

      {/* Card Container */}
      <div
        style={{
          background: 'rgba(30, 41, 59, 0.95)',
          borderRadius: '12px',
          padding: '48px 56px',
          border: '1px solid rgba(100, 116, 139, 0.5)',
        }}
      >
        <Text
          style={{
            fontSize: '13px',
            color: 'rgba(255, 255, 255, 0.5)',
            textTransform: 'uppercase',
            letterSpacing: '1.5px',
            display: 'block',
            marginBottom: '24px',
            textAlign: 'center',
          }}
        >
          Get Started
        </Text>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
          }}
        >
          <Dropdown
            menu={{
              items,
              style: {
                minWidth: '200px',
              },
            }}
            trigger={['hover']}
            placement="bottom"
          >
            <Button
              size="large"
              icon={<DatabaseOutlined />}
              style={{
                width: '240px',
                height: '50px',
                fontSize: '15px',
                fontWeight: 500,
                background: 'rgba(0, 217, 255, 0.2)',
                color: '#00d9ff',
                border: '1px solid rgba(0, 217, 255, 0.5)',
                borderRadius: '8px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
              }}
            >
              Example Data
            </Button>
          </Dropdown>

          <Button
            size="large"
            icon={<UploadOutlined />}
            style={{
              width: '240px',
              height: '50px',
              fontSize: '15px',
              fontWeight: 500,
              background: 'transparent',
              color: 'rgba(255, 255, 255, 0.85)',
              border: '1px solid rgba(100, 116, 139, 0.6)',
              borderRadius: '8px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }}
          >
            Upload
          </Button>
        </div>
      </div>

      {/* Footer hint */}
      <Text
        style={{
          fontSize: '13px',
          color: 'rgba(255, 255, 255, 0.4)',
          marginTop: '40px',
        }}
      >
        Hover over "Example Data" to explore sample datasets
      </Text>
    </div>
  );
};

export default HomePage;
