import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import ITutorialService from "../../../services/ITutorialService";
import {Tutorial} from "../../../types/TutorialType";

export default class GetTutorialHandler implements ISubHandler<void, Tutorial | null> {
    public readonly requestType = HandlersType.PullTutorial;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly tutorialService: ITutorialService,
    ) {
        this.logger = logger.clone('[GET_TUTORIAL]');
    }

    async handle(user: User, payload: undefined): Promise<Result<Tutorial | null, ApiError>> {
        this.logger.info(`Getting tutorial for user: uid=${user.uid}, username=${user.guestName}`);
        return await this.tutorialService.getTutorial(user.uid);
    }

    validatePayload(payload: any): Result<void, ApiError> {
        return ok(undefined);
    }
}