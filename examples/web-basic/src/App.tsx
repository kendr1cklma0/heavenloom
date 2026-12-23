import { useEffect, useState } from 'react';
import { HeavenloomCanvas } from 'heavenloom/skia';
import { EXAMPLES, type Example } from './scenes';

const names = Object.keys(EXAMPLES);

export function App() {
  const [name, setName] = useState(names[0]);
  const [example, setExample] = useState<Example>();
  const [timeMs, setTimeMs] = useState(0);
  const [hour, setHour] = useState(16);
  const [lit, setLit] = useState(true);

  // The example is kept in state because the renderer caches by identity.
  useEffect(() => {
    let current = true;
    EXAMPLES[name]().then((loaded) => {
      if (!current) return;
      setExample(loaded);
      setHour(loaded.scene.hour);
    });
    return () => {
      current = false;
    };
  }, [name]);

  useEffect(() => {
    let request = requestAnimationFrame(function tick(now) {
      setTimeMs(now);
      request = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(request);
  }, []);

  if (!example) return null;
  const { scene, unlit, images, zoom } = example;
  const minutes = String(Math.round((hour % 1) * 60)).padStart(2, '0');
  return (
    <>
      <nav>
        {names.map((item) => (
          <button key={item} aria-pressed={item === name} onClick={() => setName(item)}>
            {item}
          </button>
        ))}
      </nav>
      <HeavenloomCanvas
        scene={lit ? scene : unlit}
        images={images}
        timeMs={timeMs}
        hour={hour}
        width={scene.size.width * zoom}
        height={scene.size.height * zoom}
      />
      <label>
        {`${String(Math.floor(hour)).padStart(2, '0')}:${minutes}`}
        <input
          type="range"
          min="0"
          max="23.75"
          step="0.25"
          value={hour}
          onChange={(event) => setHour(Number(event.target.value))}
        />
      </label>
      <label>
        <input type="checkbox" checked={lit} onChange={(event) => setLit(event.target.checked)} />
        Lighting
      </label>
    </>
  );
}
