import {err, ok, Result} from "neverthrow";
import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ApiError, InputValidationError} from "../../../types/Errors";
import IManualDataService from "../../../services/IManualDataService";
import {ManualData} from "../../../data/ManualData";

const BPM_MIN = 20;
const BPM_MAX = 200;
const SPEED_MIN = 0.2;
const SPEED_MAX = 1.5;

export default class PushManualDataHandler implements ISubHandler<ManualData, boolean> {
    public readonly requestType = HandlersType.PushManualData;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly manualDataService: IManualDataService,
    ) {
        this.logger = logger.clone('[PUSH_MANUAL_DATA]');
    }

    async handle(user: User, payload: ManualData): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing manual data for user: uid=${user.uid}, username=${user.userName}`);
        return await this.manualDataService.pushManualData(user.uid, payload);
    }

    validatePayload(payload: any): Result<ManualData, ApiError> {
        if (!payload || typeof payload !== 'object') {
            return err(new InputValidationError(`Invalid manual data payload: ${JSON.stringify(payload)}`));
        }

        const {bpm, fishSpeed, landscapeSpeed} = payload;

        if (typeof bpm !== 'number' || isNaN(bpm) || !Number.isInteger(bpm) || bpm < BPM_MIN || bpm > BPM_MAX) {
            return err(new InputValidationError(`Invalid bpm value: ${bpm}. Must be an integer between ${BPM_MIN} and ${BPM_MAX}`));
        }
        if (typeof fishSpeed !== 'number' || isNaN(fishSpeed) || fishSpeed < SPEED_MIN || fishSpeed > SPEED_MAX) {
            return err(new InputValidationError(`Invalid fishSpeed value: ${fishSpeed}. Must be a number between ${SPEED_MIN} and ${SPEED_MAX}`));
        }
        if (typeof landscapeSpeed !== 'number' || isNaN(landscapeSpeed) || landscapeSpeed < SPEED_MIN || landscapeSpeed > SPEED_MAX) {
            return err(new InputValidationError(`Invalid landscapeSpeed value: ${landscapeSpeed}. Must be a number between ${SPEED_MIN} and ${SPEED_MAX}`));
        }

        return ok({bpm, fishSpeed, landscapeSpeed});
    }
}
