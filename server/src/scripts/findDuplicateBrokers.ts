import mongoose from 'mongoose';
import { connectDatabase } from '../config/db.js';
import { Broker } from '../models/Broker.js';
import { Recommendation } from '../models/Recommendation.js';
import { normalizeBrokerName } from '../services/broker/normalization.service.js';

type BrokerRecord = { _id: unknown; name: string; aliases: string[] };
type AffectedRecommendation = { _id: unknown; broker: unknown; recommendationDate?: Date; stock?: { symbol?: string; companyName?: string } | null };

async function findDuplicateBrokers() {
  await connectDatabase();
  const brokers = await Broker.find().select('_id name aliases').lean() as unknown as BrokerRecord[];
  const groups = new Map<string, BrokerRecord[]>();
  for (const broker of brokers) {
    const keys = new Set([broker.name, ...(broker.aliases || [])].map(normalizeBrokerName).filter(Boolean));
    for (const key of keys) {
      const group = groups.get(key) || [];
      if (!group.some((item) => String(item._id) === String(broker._id))) group.push(broker);
      groups.set(key, group);
    }
  }

  let duplicateGroups = 0;
  let affectedRecords = 0;
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    duplicateGroups++;
    const brokerIds = group.map((broker) => broker._id);
    const recommendations = await Recommendation.find({ broker: { $in: brokerIds } })
      .select('_id broker recommendationDate stock')
      .populate('stock', 'symbol companyName')
      .sort({ recommendationDate: -1 })
      .lean() as unknown as AffectedRecommendation[];
    affectedRecords += recommendations.length;
    console.log(`\nDuplicate broker group: "${key}" (${group.length} brokers, ${recommendations.length} records)`);
    for (const broker of group) console.log(`  - ${broker.name} (${String(broker._id)})${broker.aliases?.length ? ` aliases: ${broker.aliases.join(', ')}` : ''}`);
    for (const record of recommendations) {
      const date = record.recommendationDate ? new Date(record.recommendationDate).toISOString().slice(0, 10) : 'unknown date';
      console.log(`    * ${String(record._id)} | ${record.stock?.symbol || 'unknown stock'} | ${date} | broker ${String(record.broker)}`);
    }
  }
  console.log(`\nDry run complete. ${duplicateGroups} duplicate broker groups, ${affectedRecords} affected records. No data was changed.`);
  await mongoose.disconnect();
}

findDuplicateBrokers().catch(async (error) => {
  console.error('Duplicate broker dry run failed:', error);
  await mongoose.disconnect();
  process.exit(1);
});
