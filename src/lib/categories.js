export const CATS = [
  { key: 'hotel', label: 'Hotel activities', icon: 'bed-outline', color: '#2F6FDE' },
  { key: 'resort', label: 'Resort activities', icon: 'sunny-outline', color: '#E8890C' },
  { key: 'campsite', label: 'Campsite activities', icon: 'bonfire-outline', color: '#2E9E5B' },
  { key: 'guide', icon: 'compass-outline', color: '#0E9AA7' },
];
export const catColor = (k) => CATS.find((c) => c.key === k)?.color || '#1B4432';
export const catIcon = (k) => CATS.find((c) => c.key === k)?.icon || 'apps-outline';
export const categoryLabel = (category, accommodationAvailable = false) => {
  if (category === 'activity') return 'Activities';
  const label = category ? category[0].toUpperCase() + category.slice(1) : 'Place';
  if (accommodationAvailable) return `${label} · Accommodation`;
  return label;
};
export const audienceLabel = (audience) => ({
  adult: 'Adult',
  child: 'Child',
  foreigner: 'Foreign visitor',
  resident: 'Local resident',
  local_adult: 'Local adult',
  local_child: 'Local child',
  foreign_adult: 'Foreign adult',
  foreign_child: 'Foreign child',
  group: 'Group',
  vip: 'VIP',
  vvip: 'VVIP',
  regular: 'Regular',
}[audience] || audience);
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const DAY_NAMES = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
export const AMENITIES = ['Wi-Fi', 'Parking', 'Swimming pool', 'Restaurant', 'Bar', 'Air conditioning', 'Breakfast included', 'Pets allowed', 'Laundry', 'Gym', 'Spa',
  'Airport shuttle', '24h reception', 'Kitchen', 'TV', 'Hot water', 'Power backup', 'Toilets', 'Showers', 'Fire pit', 'Family friendly', 'Wheelchair access', 'Free drinking water', 'Security'];