export const samples = [
  {
    id: 'react-state-bug',
    name: 'React State Bug',
    fileName: 'Dashboard.jsx',
    language: 'javascript',
    summary: 'Broken JSX plus risky state mutation patterns.',
    code: `import React, { useState } from 'react';

export default function Dashboard() {
  const [items, setItems] = useState(['Alpha', 'Beta']);
  const count = items.length;

  function addItem() {
    items.push('Gamma');
    setItems(items);
  }

  return (
    <section className="panel">
      <h1>Items: {count}</h1>
      <button onClick={addItem}>Add</button>
      <ul>
        {items.map((item) => (
          <li>{item.toUpperCase()}</li>
        ))}
      </ul>
    </section>
  );
`,
  },
  {
    id: 'js-runtime-risk',
    name: 'JavaScript Risk Scan',
    fileName: 'runner.js',
    language: 'javascript',
    summary: 'Syntax error, unsafe dynamic execution, and off-by-one loop.',
    code: `const users = ['Sameer', 'Maya', 'Ayaan'];

function printUsers(list) {
  for (let index = 0; index <= list.length; index++) {
    console.log(list[index].toUpperCase());
  }
}

const handler = new Function('payload', 'return eval(payload)');

if (users.length = 3) {
  printUsers(users);
}
`,
  },
  {
    id: 'html-quality',
    name: 'HTML Quality',
    fileName: 'index.html',
    language: 'html',
    summary: 'Missing metadata, duplicate IDs, and mismatched tags.',
    code: `<!doctype html>
<html>
  <head>
    <title>Broken App</title>
  </head>
  <body>
    <main id="app">
      <section id="hero">
        <h1 onclick="alert('hi')">Debug Me</h1>
        <p>Code Doctor checks markup.
      </article>
      <section id="hero">
        <button>Run</button>
      </section>
    </main>
  </body>
</html>
`,
  },
  {
    id: 'css-audit',
    name: 'CSS Audit',
    fileName: 'layout.css',
    language: 'css',
    summary: 'CSS parser error plus maintainability warnings.',
    code: `.dashboard {
  display: grid;
  grid-template-columns: 320px 1fr;
  widht: 1200px;
  color: #111;
  color: #222;
}

.modal {
  position: absolute;
  z-index: 999999 !important;
  animation: floaty 2s infinite;
  background: linear-gradient(90deg, #ffffff, #f4f4f4
}
`,
  },
  {
    id: 'json-config',
    name: 'JSON Config',
    fileName: 'config.json',
    language: 'json',
    summary: 'Invalid JSON configuration object.',
    code: `{
  "name": "code-doctor",
  "strict": true,
  "rules": ["syntax", "security", "style",],
  "threshold": 80
}
`,
  },
];

export const emptyFile = {
  id: 'scratch',
  name: 'Scratch.jsx',
  fileName: 'Scratch.jsx',
  language: 'javascript',
  summary: 'Start typing or paste code to analyze it locally.',
  code: `export function Scratch() {
  const message = 'Paste code here';

  return (
    <main>
      <h1>{message}</h1>
    </main>
  );
}
`,
};
