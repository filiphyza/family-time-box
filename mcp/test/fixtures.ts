import type { FamilyTreeData } from '../../types';

// A small three-generation family. Filip is the archive owner (rootId).
export const tree: FamilyTreeData = {
  rootId: 'filip',
  people: [
    { id: 'palo', name: 'Pavol Hyža', firstName: 'Pavol', lastName: 'Hyža', birthDate: '1931', deathDate: '2004', relationshipGender: 'male', locations: ['Senica'] },
    { id: 'anna', name: 'Anna Hyžová', firstName: 'Anna', lastName: 'Hyžová', maidenName: 'Kudláčová', relationshipGender: 'female' },
    { id: 'jan', name: 'Ján Hyža', firstName: 'Ján', lastName: 'Hyža', birthDate: '1960-05', relationshipGender: 'male' },
    { id: 'eva', name: 'Eva Hyžová', relationshipGender: 'female' },
    { id: 'filip', name: 'Filip Hyža', firstName: 'Filip', lastName: 'Hyža', birthDate: '1989-03-14', relationshipGender: 'male' },
    { id: 'roman', name: 'Roman Kudláč', relationshipGender: 'male' },
  ],
  families: [
    { id: 'f1', parentIds: ['palo', 'anna'], childIds: ['jan'] },
    { id: 'f2', parentIds: ['jan', 'eva'], childIds: ['filip'] },
  ],
};

export const rawPhotos = [
  {
    id: 'p1', fileName: 'img001.jpg', uploadDate: 1, dateOfPhoto: '1994-06', location: 'Senica',
    description: 'Škôlka v Senici', people: ['Filip Hyža', 'Roman Kudláč'], tags: ['škôlka'], isRestoring: false,
    faceTags: [
      { id: 't1', name: 'Filip Hyža', personId: 'filip', x: 40.2, y: 30.7 },
      { id: 't2', name: 'Roman Kudláč', x: 60, y: 31 },
    ],
    faceRecognition: { modelId: 'sface', faces: [{ id: 'a', x: 0, y: 0, width: 1, height: 1, confidence: 1, embedding: [0.1, 0.2] }, { id: 'b', x: 0, y: 0, width: 1, height: 1, confidence: 1, embedding: [0.3] }, { id: 'c', x: 0, y: 0, width: 1, height: 1, confidence: 1, embedding: [0.4] }] },
    similarityIndex: { modelId: 'm', preprocessingVersion: 1, originalRevision: 'r', descriptor: { embedding: [1, 2, 3], gray: [], mean: 0, deviation: 0, saturation: 0, aspect: 1 } },
    duplicateCheck: { version: 1, originalRevision: 'r', copy: { width: 1, height: 1, data: 'AA==' } },
    originalUrl: 'images/p1_original.jpg', thumbnailUrl: 'images/p1_thumbnail.webp',
  },
  {
    id: 'p2', fileName: 'img002.jpg', uploadDate: 2, dateOfPhoto: '1962', location: 'Bratislava',
    description: 'Pavol at work', people: ['Pavol Hyža', 'Ján Hyža'], tags: [], isRestoring: false,
    faceTags: [
      { id: 't3', name: 'Pavol Hyža', personId: 'palo', x: 50, y: 50 },
      // The AI proposed Ján and added his name to the photo; nobody confirmed it yet.
      { id: 't4', name: 'Ján Hyža', personId: 'jan', x: 20, y: 50, aiSuggested: true, aiAddedPerson: true },
    ],
    aiMetadata: { location: { value: 'Senica', sourcePhotoIds: ['p1'] } },
    originalUrl: 'images/p2_original.jpg', restoredUrl: 'images/p2_restored.jpg',
  },
  {
    id: 'p3', fileName: 'img003.jpg', uploadDate: 3, dateOfPhoto: '', description: '', people: [], tags: ['výlet'], isRestoring: false,
    faceTags: [], faceRecognition: { modelId: 'sface', faces: [{ id: 'd', x: 0, y: 0, width: 1, height: 1, confidence: 1, embedding: [0.5] }] },
    originalUrl: 'images/p3_original.jpg',
  },
  {
    id: 'p4', fileName: 'img004.jpg', uploadDate: 4, dateOfPhoto: '1995-12-24', location: 'Senica', description: 'Vianoce',
    people: ['Filip Hyža', 'Ján Hyža', 'Teta Mária'], tags: ['Vianoce'], isRestoring: false,
    faceTags: [{ id: 't5', name: 'Ján Hyža', personId: 'jan', x: 10, y: 10 }],
    originalUrl: 'images/p4_original.jpg',
  },
];
