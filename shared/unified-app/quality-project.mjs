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

export function resolveNamedRows(input, ids) {
  check(input && typeof input === 'object' && !Array.isArray(input), 'Return a JSON object keyed by the named states.');
  check(Object.keys(input).length === ids.length, 'Return exactly these states: ' + ids.join(', '));
  return qualityProject(ids.map(id => {
    const row = Object.hasOwn(input, id) && input[id];
    check(Array.isArray(row) && row.length === 5, id + ': use [title,value,up,down,ok].');
    return [...row.slice(0, 2), ...row.slice(2).map((target, i) => {
      const index = ids.indexOf(target);
      check(index >= 0, id + '.' + keys[i] + ': name a state from ' + ids.join(', '));
      return index;
    })];
  }));
}

export function checkQualityViews(rows, views) {
  const icons = ['clock', 'drop', 'play', 'check', 'next', 'back', 'plus'];
  check(Array.isArray(views) && views.length === rows.length, 'Provide one semantic view per state.');
  views.forEach((v, i) => {
    check(Array.isArray(v), 'state ' + i + ': expected a semantic view tuple.');
    const [label, unit, amount, max, icon, note, action] = v;
    const text = /^[A-Za-z0-9 %.-]{0,20}$/;
    check(v.length === 7 && typeof label === 'string' && label.trim() && text.test(label)
      && typeof unit === 'string' && unit.length <= 4 && text.test(unit)
      && typeof note === 'string' && text.test(note), 'state ' + i + ': provide a short metric label, optional unit and optional status.');
    check(Number.isInteger(amount) && Number.isInteger(max) && amount >= 0 && amount <= max && max <= 999,
      'state ' + i + ': gauge must satisfy 0 ≤ amount ≤ max ≤ 999.');
    check(icons.includes(icon) && (action === '' || icons.includes(action)), 'state ' + i + ': use an SDK pictogram.');
    check((rows[i][4] !== i) === Boolean(action), 'state ' + i + ': show an OK pictogram only for an active OK action.');
  });
  return views;
}

export function legacyQualitySource(rows, views, iconSource) {
  return iconSource + `\nvar rows=${JSON.stringify(qualityProject(rows))},views=${JSON.stringify(checkQualityViews(rows, views))},state=0;
function on_start(){
 var r=rows[state],v=views[state];
 ui.clear(15);n4Icon(v[4],24,21,0);ui.font('serif');ui.text(49,16,r[0],1,0);
 ui.rect(24,52,352,2,0);ui.rect(24,75,352,150,0);ui.rect(26,77,348,146,15);
 ui.font('sans');ui.text(43,91,v[0],1,0);
 ui.font('display_lg');var value=v[3]?r[1]:v[5];var end=43+ui.measure(value,1);ui.text(43,115,value,1,0);
 ui.font('sans');if(v[1])ui.text(end+10,145,v[1],1,0);
 if(v[3]){ui.rect(43,180,210,12,0);ui.rect(45,182,206,8,15);
 var fill=Math.floor(206*v[2]/v[3]);if(fill)ui.rect(45,182,fill,8,0);}
 if(v[3]&&v[5])ui.text(43,198,v[5],1,0);
 if(r[2]!==state)n4Icon('up',24,251,0);
 if(r[3]!==state)n4Icon('down',59,251,0);
 if(r[4]!==state)n4Icon(v[6],347,251,0);
 ui.present();
}
function on_key(k){
 var next=rows[state][k==='up'?2:k==='down'?3:k==='ok'?4:0];
 if(typeof next==='number'&&next!==state){state=next;on_start();}
}
function on_playtest_state(){return JSON.stringify({state:state});}
`;
}

export function nextQualityData(rows, views, font, iconPaths) {
  qualityProject(rows);
  checkQualityViews(rows, views);
  const glyphs = new DataView(font.buffer, font.byteOffset, font.byteLength);
  check(new TextDecoder().decode(font.subarray(0, 4)) === 'N4AF', 'Expected the NOTE4 AA font pack.');
  const face = Array.from({length: glyphs.getUint16(6, true)}, (_, i) => 16 + 24*i).find(i => font[i] === 1);
  check(face !== undefined && font[face+1] === 2 && font[face+2] === 20 && font[face+3] === 20, 'Expected the 20px AA sans face.');
  const count = glyphs.getUint32(face+8,true), codes = glyphs.getUint32(face+12,true);
  const adv = glyphs.getUint32(face+16,true), bitmap = glyphs.getUint32(face+20,true);
  const ascii = new Map(Array.from({length: count}, (_, i) => [glyphs.getUint16(codes+2*i,true),i]));
  const data = rows.map(([title, value, up, down, ok], i) => {
    const [label, unit, amount, max, icon, note, action] = views[i];
    return '{' + [title, value, label, unit, note].map(JSON.stringify).concat(
      [amount, max, iconPaths.ids.indexOf(icon), iconPaths.ids.indexOf(action), '{' + [up, down, ok].join(',') + '}']).join(',') + '}';
  }).join(',\n');
  const chars = Array.from({length: 95}, (_, i) => ascii.get(i + 32));
  for (const ch of new Set(rows.flatMap((row,i) => [...row[0]+row[1]+views[i][0]+views[i][1]+views[i][5]]))) {
    check(ascii.has(ch.charCodeAt(0)) && font[adv+ascii.get(ch.charCodeAt(0))] > 0, 'Missing proportional glyph: ' + ch);
  }
  return 'static const Row rows[] = {\n' + data + '\n};\n' +
    'static const unsigned char advance[] = {' + chars.map(i => i === undefined ? 0 : font[adv+i]).join(',') + '};\n' +
    'static const unsigned char font[][100] = {' + chars.map(i => '{' + (i === undefined ? '0' : [...font.subarray(bitmap+i*100,bitmap+(i+1)*100)]) + '}').join(',\n') + '};\n' +
    'static const Segment icons[][8] = {' + iconPaths.paths.map(lines => '{' + lines.map(line => '{' + line.join(',') + '}').join(',') + ',{-1,0,0,0}}').join(',') + '};\n';
}
