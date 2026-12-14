'use strict';

// The browser and API contracts are compared by the narrative integration tests.
const arrangementValues = {
  style: ['restrained', 'lyrical', 'driving', 'martial', 'suspense', 'resolving'],
  lead: ['ensemble', 'plucked', 'bowed', 'wind', 'piano', 'guitar', 'synth'],
  groove: ['sparse', 'pulse', 'flowing', 'half-time', 'driving', 'suspended'],
  articulation: ['short', 'sustained', 'mixed'],
};
const arrangementSchema = {
  type: 'object', additionalProperties: false,
  properties: Object.fromEntries(Object.entries(arrangementValues).map(([key, values]) => [key, { type: 'string', enum: values }])),
  required: Object.keys(arrangementValues),
};
function checkedArrangement(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return null;
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(value);
  if (keys.length !== 4 || keys.some(key => !Object.hasOwn(arrangementValues, key) || !Object.hasOwn(descriptors[key], 'value'))) return null;
  if (Object.entries(arrangementValues).some(([key, values]) => !values.includes(value[key]))) return null;
  return Object.fromEntries(Object.keys(arrangementValues).map(key => [key, value[key]]));
}
module.exports = { arrangementValues, arrangementSchema, checkedArrangement };
