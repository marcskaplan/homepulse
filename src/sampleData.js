export const DEFAULT_SETTINGS = {
  lakehouseName: 'Birchwood Lakehouse',
  latitude: 44.3125,
  longitude: -74.1292,
  timezone: 'America/New_York',
  briefHourLocal: 20,
  recipientEmail: '',
  emailEnabled: false,
  ntfyServer: 'https://ntfy.sh',
  ntfyTopic: '',
  ntfyEnabled: true,
  nestProjectId: '',
  snowReferenceNote: 'Deck railing bottom gap is 4 in; cedar chair seat is 15 in; top stair tread is 7 in high.',
};

export const SAMPLE_CAMERAS = [
  {
    id: 'sample-driveway',
    name: 'Driveway Cam',
    location: 'North Driveway',
    sdmDeviceId: '',
    captureMode: 'auto',
    isSnowReference: false,
    scaleReferenceNote: 'Mailbox post base clears snow around 12 in.',
  },
  {
    id: 'sample-porch',
    name: 'Front Porch',
    location: 'Main Entry',
    sdmDeviceId: '',
    captureMode: 'clip_preview',
    isSnowReference: false,
    scaleReferenceNote: 'Top porch step riser is 7 in.',
  },
  {
    id: 'sample-deck',
    name: 'Back Deck & Dock',
    location: 'Lakeside',
    sdmDeviceId: '',
    captureMode: 'webrtc',
    isSnowReference: true,
    scaleReferenceNote: 'Deck railing bottom gap is 4 in; patio table is 28 in tall.',
  },
];

export const SAMPLE_BRIEF = {
  id: 'sample-brief',
  dateKey: '2026-12-25',
  headline: '4.5" fresh snowfall · 3 visits consolidated across 3 cameras',
  overviewNarrative:
    'Steady lake-effect snow fell overnight, adding roughly 4.5" on the back deck (11.2" total snowpack), closely matching the nearby weather station reading of 4.8". Your plow contractor cleared the driveway at 6:15 AM and exited by 6:28 AM. A small group of three deer crossed the lakeside lawn near the dock at 7:42 AM. Later, a brown delivery van stopped in the driveway at 2:02 PM, with the driver dropping a package on the front porch before leaving—counted once across both cameras. No unexpected activity occurred after dark except a fox passing near the boathouse.',
  snowNewInches: 4.5,
  snowTotalInches: 11.2,
  snowWeatherCrossCheckInches: 4.8,
  snowNote:
    'Snow sits just above the 4 in bottom railing gap on the lakeside deck with drifting near the stairs. Cross-checked against nearby station (4.8" 24h snowfall, 24°F).',
  countPeople: 1,
  countVehicles: 2,
  countAnimals: 4,
  countOther: 1,
  animalBreakdown: [
    { species: 'Deer', count: 3 },
    { species: 'Fox', count: 1 },
  ],
  deduplicatedVisits: [
    {
      timeRange: '6:15 AM – 6:28 AM',
      cameras: ['Driveway Cam'],
      category: 'vehicle',
      summary: 'Yellow pickup with snowplow cleared the upper and lower driveway turnaround.',
    },
    {
      timeRange: '7:42 AM – 7:49 AM',
      cameras: ['Back Deck & Dock'],
      category: 'animal',
      summary: 'Three whitetail deer walked from the treeline across the yard toward the dock.',
    },
    {
      timeRange: '2:02 PM – 2:05 PM',
      cameras: ['Driveway Cam', 'Front Porch'],
      category: 'person',
      summary: 'Delivery van parked, driver left one medium box on the porch, then departed (merged into 1 visit).',
    },
    {
      timeRange: '9:10 PM',
      cameras: ['Back Deck & Dock'],
      category: 'animal',
      summary: 'Single red fox trotted past the deck stairs toward the boathouse.',
    },
  ],
  emailSent: false,
  ntfySent: false,
  sentAt: '',
};

export const SAMPLE_SNOW_HISTORY = [
  {
    id: 'sample-snow-1',
    dateKey: '2026-12-25',
    measuredAt: '2026-12-25T13:00:00Z',
    cameraId: 'sample-deck',
    newSnowInches: 4.5,
    totalDepthInches: 11.2,
    weatherApiSnowInches: 4.8,
    temperatureF: 24,
    confidence: 'High',
    reasoning: 'Fresh snow covers the 4 in bottom gap of the deck railing and adds ~4.5 in above yesterday’s packed layer.',
  },
  {
    id: 'sample-snow-2',
    dateKey: '2026-12-24',
    measuredAt: '2026-12-24T13:00:00Z',
    cameraId: 'sample-deck',
    newSnowInches: 2.0,
    totalDepthInches: 6.7,
    weatherApiSnowInches: 2.2,
    temperatureF: 27,
    confidence: 'Medium',
    reasoning: 'Light dusting overnight reached nearly halfway up the deck chair leg cross-brace.',
  },
];
