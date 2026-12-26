import './lib/legacyStorageMigration';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/fonts.css';
import './styles/global.css';
import { applyAppearance } from '@/lib/appearance';
import { loadAppearance } from '@/lib/appearanceStorage';
import DetachedFilePreviewWindow from '@/components/ai/DetachedFilePreviewWindow';
import FilePreviewLightboxHost from '@/components/ai/FilePreviewLightboxHost';

const root = document.getElementById('root');
if (!root) {
  throw new Error('Root element #root not found');
}

applyAppearance(loadAppearance());
window.addEventListener('storage', () => {
  applyAppearance(loadAppearance());
});

const params = new URLSearchParams(window.location.search);
const id = params.get('id') ?? '';

createRoot(root).render(
  <StrictMode>
    <DetachedFilePreviewWindow id={id} />
    <FilePreviewLightboxHost />
  </StrictMode>,
);
