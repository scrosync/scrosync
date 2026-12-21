import { ext } from './api';
import { PROVIDERS, originsOf } from './providers';

const list = document.getElementById('providers')!;
const focus = location.hash.slice(1);

async function render() {
  list.replaceChildren();
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const has = await ext.permissions.contains({ origins: originsOf(p) });
    const li = document.createElement('li');
    if (id === focus) li.className = 'focus';
    const label = document.createElement('span');
    label.textContent = `${p.name}: ${has ? 'allowed' : 'not allowed'}`;
    const button = document.createElement('button');
    button.textContent = has ? 'Remove access' : 'Allow access';
    // permissions.request must run inside this click handler (a user gesture).
    button.onclick = async () => {
      await (has ? ext.permissions.remove({ origins: originsOf(p) }) : ext.permissions.request({ origins: originsOf(p) }));
      await render();
    };
    li.append(label, button);
    list.append(li);
  }
}

void render();
