import { useEffect } from 'react';
import { useMainSurface } from '@/components/MainSurface';
import { useFilePreviewLightbox } from '@/store/filePreviewLightbox';
import FilePreviewDrawer from './FilePreviewDrawer';

export default function FilePreviewLightboxHost() {
  const target = useFilePreviewLightbox((state) => state.target);
  const sidebarFallback = useFilePreviewLightbox((state) => state.sidebarFallback);
  const close = useFilePreviewLightbox((state) => state.close);
  const { setSurface } = useMainSurface();

  useEffect(() => {
    const register = useFilePreviewLightbox.getState().registerSurfaceSwitch;
    register(setSurface);
    return () => register(null);
  }, [setSurface]);

  if (!target) return null;
  return (
    <FilePreviewDrawer
      key={`${target.ref.path}:${target.cwd ?? ''}:${sidebarFallback ? 'sidebar' : 'lightbox'}`}
      refData={target.ref}
      cwd={target.cwd}
      previewFile={target.previewFile}
      diffEnabled={target.diffEnabled}
      canOpenExternally={target.canOpenExternally}
      variant={sidebarFallback ? 'overlay' : 'lightbox'}
      onClose={close}
    />
  );
}
