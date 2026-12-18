const keys = ['up', 'down', 'ok'];
const maxRows = 16;
const check = (ok, message) => { if (!ok) throw Error(message); };

export function qualityProject(rows) {
  check(Array.isArray(rows) && rows.length >= 2 && rows.length <= maxRows, 'Use 2–16 state rows.');
  rows.forEach((row, i) => {
    const where = 'state ' + i + ': ';
    check(Array.isArray(row) && row.length === 5, where + 'use [title,value,up,down,ok].');
    check(typeof row[0] === 'string' && /^[A-Za-z0-9 .!:/+-]{1,20}$/.test(row[0].trim()) && row[0] === row[0].trim(),
      where + 'use 1–20 supported ASCII title characters with no outer spaces.');
    check(typeof row[1] === 'string' && /^[0-9/:+-]{1,5}$/.test(row[1]), where + 'use a 1–5 character numeric value.');
    row.slice(2).forEach((target, k) => check(Number.isInteger(target) && target >= 0 && target < rows.length,
      where + keys[k] + ' must index an existing state.'));
    check(row.slice(2).some(target => target !== i), where + 'all keys are no-ops.');
  });
  const seen = (start) => {
    const reached = new Set([start]);
    for (const i of reached) for (const target of rows[i].slice(2)) reached.add(target);
    return reached;
  };
  check(seen(0).size === rows.length, 'A state is unreachable from state 0.');
  rows.forEach((_, i) => check(seen(i).has(0), 'state ' + i + ': add a key route back to state 0.'));
  return rows;
}

export function legacyQualitySource(rows) {
  return `var rows=${JSON.stringify(qualityProject(rows))},state=0;
function on_start(){
 var r=rows[state];
 ui.clear(15);ui.text(24,28,r[0],2,0);ui.rect(24,72,352,2,0);
 ui.text(24,116,r[1],4,0);
 ui.rect(24,242,352,2,0);ui.text(24,257,'<  >  +',2,0);ui.present();
}
function on_key(k){
 var next=rows[state][k==='up'?2:k==='down'?3:k==='ok'?4:0];
 if(typeof next==='number'&&next!==state){state=next;on_start();}
}
function on_playtest_state(){return JSON.stringify({state:state});}
`;
}

export function nextQualityData(rows, font) {
  check(font.length >= 95 * 32, 'The NOTE4 bitmap font is incomplete.');
  const data = qualityProject(rows).map(([title, value, up, down, ok]) =>
    '{' + [JSON.stringify(title), JSON.stringify(value), '{' + [up, down, ok].join(',') + '}'].join(',') + '}').join(',\n');
  return 'static const Row rows[] = {\n' + data + '\n};\n' +
    'static const unsigned char font[] = {' + [...font.subarray(0, 95 * 32)].join(',') + '};\n';
}
