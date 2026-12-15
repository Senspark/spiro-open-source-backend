import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import ITutorialService from "../../../services/ITutorialService";
import {Tutorial} from "../../../types/TutorialType";

export default class PushTutorialHandler implements ISubHandler<Tutorial, boolean> {
    public readonly requestType = HandlersType.PushTutorial;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly tutorialService: ITutorialService,
    ) {
        this.logger = logger.clone('[PUSH_TUTORIAL]');
    }

    async handle(user: User, payload: Tutorial): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing tutorial for user: uid=${user.uid}, username=${user.guestName}`);
        return await this.tutorialService.pushTutorial(user.uid, payload);
    }

    validatePayload(payload: any): Result<Tutorial, ApiError> {
        return ok(payload);
    }
}