import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IAvatarService from "../../../services/IAvatarService";

export default class GetAvatarHandler implements ISubHandler<void, string | null> {
    public readonly requestType = HandlersType.PullAvatar;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly avatarService: IAvatarService,
    ) {
        this.logger = logger.clone('[GET_AVATAR]');
    }

    async handle(user: User, payload: undefined): Promise<Result<string | null, ApiError>> {
        this.logger.info(`Getting avatar for user: uid=${user.uid}, username=${user.guestName}`);
        return await this.avatarService.getAvatar(user.uid, user.userName);
    }

    validatePayload(payload: any): Result<void, ApiError> {
        return ok(undefined);
    }
}

