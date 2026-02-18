import './App.css'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import HomePage from './pages/HomePage'
import ChromosomeViewer3D from './components/ChromosomeViewer3D'

function ViewerPage() {
  return (
    <div style={{ width: '100vw', height: '100vh', margin: 0, padding: 0, overflow: 'hidden' }}>
      <ChromosomeViewer3D
        cellLine="Calu3"
        chrId="chr8"
        startValue={127200000}
        endValue={127750000}
        sampleId={0}
        trackNames={['DNase', 'H3K4me1', 'H3K4me3', 'H3K27ac', 'H3K27me3']}
        normalize={true}
      />
    </div>
  )
}

function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/viewer" element={<ViewerPage />} />
      </Routes>
    </BrowserRouter>
  )
}

export default App
