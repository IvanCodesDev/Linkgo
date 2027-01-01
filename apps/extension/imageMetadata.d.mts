export function imageType(declared:string,head?:Uint8Array):string
export function rasterType(blob:Blob,declared?:string):Promise<string>
export const headerLimit:number
export function animatedImage(bytes:Uint8Array):boolean
export function pictureAnimation(source:Blob|string,head?:Uint8Array):Promise<boolean>
export class IncompleteImage extends Error{}
export class MissingImage extends Error{}
export class ImageBackoff extends Error{}
export function incompleteLength(response:Response,size:number):boolean
export function partialImage(response:Response):boolean
export function completeImageBlob(response:Response):Promise<Blob>
export function readImageResponse(response:Response,options?:{signal?:AbortSignal,localReader?:boolean,rasterOnly?:boolean,upload?:boolean}):Promise<Blob>
