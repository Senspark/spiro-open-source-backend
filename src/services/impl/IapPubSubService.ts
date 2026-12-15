import {v1} from '@google-cloud/pubsub';
import {ILogger} from '../index';

export class IapPubSubService {
    private subClient: v1.SubscriberClient;
    private subscriptionName: string;
    private logger: ILogger;

    constructor(subscriptionName: string, logger: ILogger) {
        this.subClient = new v1.SubscriberClient();
        this.subscriptionName = subscriptionName;
        this.logger = logger;
    }

    /**
     * Pulls up to maxMessages and invokes onMessage for each. A message is only acked if
     * onMessage resolves true (processed) — if it resolves false or throws, the message is
     * left unacked so Pub/Sub redelivers it on a later pull instead of it being lost forever.
     */
    async pull(maxMessages: number, onMessage: (payload: unknown) => Promise<boolean>): Promise<void> {
        try {
            const [response] = await this.subClient.pull({
                subscription: this.subscriptionName,
                maxMessages,
            });

            const receivedMessages = response.receivedMessages ?? [];
            if (receivedMessages.length === 0) return;

            let ackedCount = 0;
            for (const msg of receivedMessages) {
                if (!msg.message?.data || !msg.ackId) continue;

                const rawData = Buffer.from(msg.message.data as Uint8Array).toString('utf8');
                let payload: unknown;
                try {
                    payload = JSON.parse(rawData);
                } catch {
                    this.logger.warn(`[IapPubSub] Non-JSON message, acking and dropping: ${rawData}`);
                    await this.ack(msg.ackId);
                    continue;
                }

                let handled: boolean;
                try {
                    handled = await onMessage(payload);
                } catch (e) {
                    this.logger.error(`[IapPubSub] Handler threw, leaving message unacked for redelivery: ${e}`);
                    handled = false;
                }

                if (handled) {
                    await this.ack(msg.ackId);
                    ackedCount++;
                } else {
                    this.logger.warn('[IapPubSub] Handler failed, leaving message unacked for redelivery');
                }
            }

            this.logger.info(`[IapPubSub] Processed ${ackedCount}/${receivedMessages.length} messages`);
        } catch (e) {
            this.logger.error(`[IapPubSub] Error pulling messages: ${e}`);
        }
    }

    private async ack(ackId: string): Promise<void> {
        await this.subClient.acknowledge({
            subscription: this.subscriptionName,
            ackIds: [ackId],
        });
    }
}
