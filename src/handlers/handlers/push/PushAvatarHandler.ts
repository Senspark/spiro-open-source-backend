import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IAvatarService from "../../../services/IAvatarService";
import {Avatar} from "../../../types/AvatarType";

export default class PushAvatarHandler implements ISubHandler<Avatar, boolean> {
    public readonly requestType = HandlersType.PushAvatar;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly avatarService: IAvatarService,
    ) {
        this.logger = logger.clone('[PUSH_AVATAR]');
    }

    async handle(user: User, payload: Avatar): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing avatar for user: uid=${user.uid}, username=${user.guestName}`);
        return await this.avatarService.pushAvatar(user.uid, user.userName, payload);
    }

    validatePayload(payload: any): Result<Avatar, ApiError> {
        return ok(payload);
    }
}

