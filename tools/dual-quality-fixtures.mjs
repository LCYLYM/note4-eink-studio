import {resolveRoomGrid} from '../shared/unified-app/quality-project.mjs';

const water = [
  ['Water', '0/8', 0, 0, 1], ['Water', '1/8', 0, 1, 2], ['Water', '2/8', 1, 2, 3],
  ['Water', '3/8', 2, 3, 4], ['Water', '4/8', 3, 4, 5], ['Water', '5/8', 4, 5, 6],
  ['Water', '6/8', 5, 6, 7], ['Water', '7/8', 6, 7, 8], ['Water', '8/8', 7, 8, 8],
];
const game = [
  ['Vault', '1', 0, 1, 0], ['Vault', '2', 0, 2, 3], ['Vault', '3', 1, 2, 2],
  ['Vault', '3', 3, 3, 0],
];
const rooms = ['A', 'B', 'C', 'T'];
const grid = ['#A##', '#BT#', '#C##'];
const cockpit = [
  ['Overview', '84', 3, 1, 1], ['Power', '84', 0, 2, 0],
  ['Network', '1', 1, 3, 0], ['Storage', '32', 2, 0, 0],
];
export const fixtures = {
  water: {rows: water, ids: water.map((_, i) => 'cup' + i), brief: 'Title every row Water. Counter 0 through 8 (include /8 in each value). OK adds one, Up undoes one, Down does nothing. Cap the count at both ends.'},
  game: {rows: game, ids: ['a', 'b', 'c', 'treasure'], rooms, grid, brief: 'This is one room called Vault: use Vault as the title of every state. In order the states are cells A, B, C and opened treasure; values are 1, 2, 3, 3. Up/Down move among A/B/C only, without wrap. OK on B opens the adjacent chest; on opened treasure it restarts at A; on A or C it does nothing. Up/Down do nothing after opening treasure.'},
  cockpit: {rows: cockpit, ids: ['overview', 'power', 'network', 'storage'], brief: 'Pages Overview, Power, Network, Storage in that order with values 84, 84, 1, 32. Up/Down go to prior/next with wrap. OK on Overview opens Power; OK elsewhere returns to Overview.'},
};

export const views = {
  water: water.map((_, i) => ['Daily intake', 'cups', i, 8, 'drop', i === 8 ? 'Goal reached' : (8-i) + ' cups to go', i < 8 ? 'plus' : '']),
  game: resolveRoomGrid(grid, game, rooms),
  cockpit: [
    ['Battery', '%', 84, 100, 'gauge', 'Network online', 'next'],
    ['Charge remaining', '%', 84, 100, 'clock', '', 'back'],
    ['Connection', '', 0, 0, 'check', 'Online', 'back'],
    ['Space used', 'GB', 32, 64, 'clock', '32 GB free', 'back'],
  ],
};
