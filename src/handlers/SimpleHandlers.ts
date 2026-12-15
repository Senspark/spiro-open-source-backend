import {Request, Response} from "express";

export default class SimpleHandlers {
    healthCheck = (req: Request, res: Response) => {
        res.status(200).send('OK.');
    }
}
