import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {Tutorial} from "../types/TutorialType";

export default interface ITutorialService {
    getTutorial(uid: number): Promise<Result<Tutorial | null, ApiError>>;

    pushTutorial(uid: number, tutorial: Tutorial): Promise<Result<boolean, ApiError>>;
}
