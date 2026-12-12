import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';

function App() {
  const [scene, setScene] = useState(null);
  const [status, setStatus] = useState('carregando…');
  const [needsReload, setNeedsReload] = useState(false);

  const version = useRef(null);
  const timer = useRef(null);
  const snapshot = useRef(null);
  const initialized = useRef(false);
  const conflictRef = useRef(false);
  const pendingSave = useRef(false);

  useEffect(() => {
    fetch('/api/board', { cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        version.current = r.headers.get('ETag');
        const data = await r.json();
        const elements = Array.isArray(data.elements) ? data.elements : [];
        const files = data.files && typeof data.files === 'object' ? data.files : {};
        snapshot.current = JSON.stringify({ elements, files });
        setScene({ elements, files, appState: { viewBackgroundColor: '#ffffff' } });
        setStatus('carregado — F5 pra ver edições dos agentes');
      })
      .catch(() => setStatus('erro ao carregar'));

    const poll = setInterval(async () => {
      if (document.visibilityState !== 'visible' || !version.current || conflictRef.current) return;
      try {
        const r = await fetch('/api/board', { method: 'HEAD', cache: 'no-store' });
        const remoteEtag = r.headers.get('ETag');
        if (r.ok && remoteEtag && remoteEtag !== version.current) {
          conflictRef.current = true;
          setNeedsReload(true);
          setStatus('⚠ board mudou por fora — recarregue para ver a versão nova');
        }
      } catch {
        // ignora falha transitória no polling
      }
    }, 25000);

    const onBeforeUnload = (e) => {
      if (pendingSave.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    return () => {
      clearInterval(poll);
      clearTimeout(timer.current);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  const onChange = (elements, _appState, files) => {
    if (!scene || conflictRef.current) return;
    const safeFiles = files || {};
    const current = JSON.stringify({ elements, files: safeFiles });

    // Primeiro onChange ocorre no mount quando a Excalidraw normaliza elements.
    if (!initialized.current) {
      initialized.current = true;
      snapshot.current = current;
      return;
    }

    if (current === snapshot.current) return;

    pendingSave.current = true;
    setStatus('salvando…');
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const body = JSON.stringify({
          type: 'excalidraw',
          version: 2,
          source: 'board-assincrono',
          elements,
          appState: {},
          files: safeFiles,
        });
        const r = await fetch('/api/board', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'If-Match': version.current || '',
          },
          body,
        });
        pendingSave.current = false;
        if (r.status === 409 || r.status === 428) {
          conflictRef.current = true;
          setNeedsReload(true);
          setStatus('⚠ alguém editou por fora — recarregue antes de continuar');
        } else if (r.ok) {
          version.current = r.headers.get('ETag');
          snapshot.current = current;
          setStatus('salvo ' + new Date().toLocaleTimeString('pt-BR'));
        } else {
          setStatus(`erro ao salvar (HTTP ${r.status})`);
        }
      } catch {
        pendingSave.current = false;
        setStatus('erro de rede ao salvar');
      }
    }, 1500);
  };

  if (!scene) return <p style={{ fontFamily: 'sans-serif', padding: 20 }}>{status}</p>;

  return (
    <div style={{ height: '100%' }}>
      <div
        style={{
          position: 'absolute',
          zIndex: 10,
          bottom: 8,
          left: 8,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          fontFamily: 'sans-serif',
          fontSize: 12,
          background: needsReload ? '#fff3cd' : '#fff',
          border: needsReload ? '1px solid #f0ad4e' : '1px solid #ddd',
          padding: '4px 10px',
          borderRadius: 6,
          opacity: 0.95,
        }}
      >
        <span>{status}</span>
        {needsReload && (
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              fontSize: 12,
              cursor: 'pointer',
              padding: '2px 8px',
              borderRadius: 4,
              border: '1px solid #888',
              background: '#fff',
            }}
          >
            Recarregar
          </button>
        )}
      </div>
      <Excalidraw initialData={scene} onChange={onChange} langCode="pt-BR" />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
